/**
 * Browser `sqlite-wasm` adapter implementing {@link SqliteDriver} over a dedicated Web Worker.
 *
 * Manages worker lifecycle, RPC request/response correlation, serialized transaction
 * queueing, and timeout enforcement for single-tab OPFS SAHPool persistence.
 */

import { AppError, DatabaseError, TransactionError } from '#lib/error';

import {
	SQLITE_OP_TIMEOUT_MS,
	type ExecuteResult,
	type SqlValue,
	type SqliteDriver,
	type SqliteExecutor
} from '../driver';
import type { WorkerRequest, WorkerRequestPayload, WorkerResponse } from '../worker/protocol';

/** Deferred promise callbacks for an in-flight worker RPC request. */
interface PendingRequest {
	resolve: (value: unknown) => void;
	reject: (reason: unknown) => void;
}

/** Timeout (ms) for graceful worker close before terminating unconditionally. */
const WORKER_CLOSE_TIMEOUT_MS = 500;

/**
 * Opens an OPFS-backed `sqlite-wasm` database in a dedicated Web Worker.
 *
 * @param dbName - Database filename inside the OPFS SAHPool VFS.
 * @returns An initialized {@link SqliteDriver} connected to the worker.
 * @throws {DatabaseError} If spawning the worker or opening the database fails.
 */
export async function openWasmSqliteDriver(dbName: string): Promise<SqliteDriver> {
	let worker: Worker;
	try {
		worker = new Worker(new URL('../worker/dedicated.worker.ts', import.meta.url), {
			type: 'module'
		});
	} catch (error) {
		throw new DatabaseError('Failed to spawn SQLite worker', { cause: error });
	}

	let nextRequestId = 1;
	let closed = false;
	const pending = new Map<number, PendingRequest>();
	let queueTail: Promise<void> = Promise.resolve();

	const rejectAllPending = (error: DatabaseError): void => {
		for (const entry of pending.values()) {
			entry.reject(error);
		}
		pending.clear();
	};

	worker.onmessage = (event: MessageEvent<WorkerResponse>): void => {
		const response = event.data;
		const entry = pending.get(response.id);
		if (entry === undefined) {
			return;
		}
		pending.delete(response.id);

		if (response.ok) {
			entry.resolve(response.result);
			return;
		}

		const detail =
			response.name !== undefined
				? `${response.name}: ${response.message}`
				: response.message;
		entry.reject(new DatabaseError(detail));
	};

	worker.onmessageerror = (event: MessageEvent): void => {
		closed = true;
		rejectAllPending(
			new DatabaseError('SQLite worker failed to deserialize message', {
				cause: event.data
			})
		);
		worker.terminate();
	};

	worker.onerror = (event: ErrorEvent): void => {
		closed = true;
		rejectAllPending(
			new DatabaseError('SQLite worker encountered an unrecoverable error', {
				cause: event.error ?? event.message
			})
		);
		worker.terminate();
	};

	/** Sends a single RPC request to the worker and awaits its correlated response. */
	const send = <T>(payload: WorkerRequestPayload, signal?: AbortSignal): Promise<T> => {
		if (closed) {
			return Promise.reject(new DatabaseError('SQLite worker connection is closed'));
		}
		if (signal?.aborted) {
			return Promise.reject(
				new TransactionError('SQLite operation aborted before execution', {
					cause: signal.reason
				})
			);
		}

		const id = nextRequestId++;
		const request: WorkerRequest = { ...payload, id };

		return new Promise<T>((resolve, reject) => {
			let onAbort: (() => void) | undefined;
			const cleanup = (): void => {
				if (signal !== undefined && onAbort !== undefined) {
					signal.removeEventListener('abort', onAbort);
				}
			};

			if (signal !== undefined) {
				onAbort = () => {
					pending.delete(id);
					cleanup();
					reject(
						new TransactionError('SQLite operation aborted', {
							cause: signal.reason
						})
					);
				};
				signal.addEventListener('abort', onAbort, { once: true });
			}

			pending.set(id, {
				resolve: (value) => {
					cleanup();
					resolve(value as T);
				},
				reject: (reason) => {
					cleanup();
					reject(
						reason instanceof Error
							? reason
							: new DatabaseError('SQLite worker request failed', { cause: reason })
					);
				}
			});

			try {
				worker.postMessage(request);
			} catch (error) {
				pending.delete(id);
				cleanup();
				reject(
					new DatabaseError('Failed to post message to SQLite worker', { cause: error })
				);
			}
		});
	};

	/** Serializes operations so standalone queries cannot interleave with active transactions. */
	const enqueue = <T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
		if (signal?.aborted) {
			return Promise.reject(
				new TransactionError('SQLite operation aborted while queued', {
					cause: signal.reason
				})
			);
		}

		const run = queueTail.then(() => {
			if (signal?.aborted) {
				throw new TransactionError('SQLite operation aborted while queued', {
					cause: signal.reason
				});
			}
			return work();
		});

		queueTail = run.then(
			() => undefined,
			() => undefined
		);

		return run;
	};

	const rawExecutor: SqliteExecutor = {
		execute(sql, params, signal) {
			return send<ExecuteResult>({ type: 'execute', sql, params }, signal);
		},
		executeMany(sql, paramSets, signal) {
			return send<ExecuteResult>({ type: 'executeMany', sql, paramSets }, signal);
		},
		select<Row extends object>(
			sql: string,
			params?: readonly SqlValue[],
			signal?: AbortSignal
		) {
			return send<Row[]>({ type: 'select', sql, params }, signal);
		}
	};

	try {
		await send<void>({ type: 'open', dbName });
	} catch (error) {
		closed = true;
		worker.terminate();
		throw error instanceof DatabaseError
			? error
			: new DatabaseError('Failed to open SQLite WASM database', { cause: error });
	}

	return {
		execute(sql, params, signal) {
			return enqueue(() => rawExecutor.execute(sql, params, signal), signal);
		},
		executeMany(sql, paramSets, signal) {
			return enqueue(() => rawExecutor.executeMany(sql, paramSets, signal), signal);
		},
		select(sql, params, signal) {
			return enqueue(() => rawExecutor.select(sql, params, signal), signal);
		},
		transaction<T>(work: (tx: SqliteExecutor) => Promise<T>, signal?: AbortSignal): Promise<T> {
			return enqueue(async () => {
				await rawExecutor.execute('BEGIN IMMEDIATE');
				let active = true;
				const txExecutor: SqliteExecutor = {
					execute(sql, params, execSignal) {
						if (!active) {
							return Promise.reject(
								new TransactionError('SQLite transaction is no longer active')
							);
						}
						return rawExecutor.execute(sql, params, execSignal);
					},
					executeMany(sql, paramSets, execSignal) {
						if (!active) {
							return Promise.reject(
								new TransactionError('SQLite transaction is no longer active')
							);
						}
						return rawExecutor.executeMany(sql, paramSets, execSignal);
					},
					select(sql, params, execSignal) {
						if (!active) {
							return Promise.reject(
								new TransactionError('SQLite transaction is no longer active')
							);
						}
						return rawExecutor.select(sql, params, execSignal);
					}
				};

				try {
					const result = await runWithTimeout(work(txExecutor), SQLITE_OP_TIMEOUT_MS);
					active = false;
					await rawExecutor.execute('COMMIT');
					return result;
				} catch (error) {
					active = false;
					try {
						await rawExecutor.execute('ROLLBACK');
					} catch {
						// Preserve the original failure rather than masking it with rollback errors.
					}
					if (error instanceof AppError) {
						throw error;
					}
					throw new DatabaseError('SQLite transaction failed', { cause: error });
				}
			}, signal);
		},
		async close(): Promise<void> {
			if (closed) {
				return;
			}
			const closePromise = send<void>({ type: 'close' });
			closed = true;

			try {
				await runWithTimeout(closePromise, WORKER_CLOSE_TIMEOUT_MS);
			} catch {
				// Best-effort graceful close; terminate worker below regardless.
			} finally {
				rejectAllPending(new DatabaseError('SQLite worker connection closed'));
				worker.terminate();
			}
		}
	};
}

/** Races a transaction callback against {@link SQLITE_OP_TIMEOUT_MS}. */
async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeoutPromise = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => {
			reject(new TransactionError(`SQLite transaction timed out after ${timeoutMs}ms`));
		}, timeoutMs);
	});

	try {
		return await Promise.race([promise, timeoutPromise]);
	} finally {
		if (timer !== undefined) {
			clearTimeout(timer);
		}
	}
}
