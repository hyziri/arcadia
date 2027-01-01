import { afterAll, afterEach, beforeAll, describe, expect, it, vi, type Mock } from 'vitest';

import { DbTable, SQLITE_OP_TIMEOUT_MS, type Database } from '#lib/db-sqlite';
import { AppError, DatabaseError, TransactionError } from '#lib/error';

import { openWasmSqliteDriver } from '../../../src/lib/db-sqlite/adapters/wasm';
import type { WorkerRequest, WorkerResponse } from '../../../src/lib/db-sqlite/worker/protocol';
import { createTestSqliteDb, makeTreeRow, type TestSqliteDb } from '../../common';

class CustomAppError extends AppError {}

interface FakeWorkerController {
	posted: WorkerRequest[];
	terminate: Mock<() => void>;
	postMessage: Mock<(req: WorkerRequest) => void>;
	emitMessage: (response: WorkerResponse) => void;
	emitError: (message: string, error?: Error) => void;
	emitMessageError: (data?: unknown) => void;
}

function installFakeWorker(
	onPost?: (req: WorkerRequest, ctrl: FakeWorkerController) => void
): FakeWorkerController {
	const posted: WorkerRequest[] = [];
	const terminate = vi.fn();
	const workerInstance: {
		onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null;
		onmessageerror: ((event: MessageEvent) => void) | null;
		onerror: ((event: ErrorEvent) => void) | null;
		postMessage: (req: WorkerRequest) => void;
		terminate: () => void;
	} = {
		onmessage: null,
		onmessageerror: null,
		onerror: null,
		postMessage(req: WorkerRequest) {
			ctrl.postMessage(req);
		},
		terminate() {
			terminate();
		}
	};

	const ctrl: FakeWorkerController = {
		posted,
		terminate,
		postMessage: vi.fn((req: WorkerRequest) => {
			posted.push(req);
			onPost?.(req, ctrl);
		}),
		emitMessage(response) {
			workerInstance.onmessage?.({ data: response } as MessageEvent<WorkerResponse>);
		},
		emitError(message, error) {
			workerInstance.onerror?.({ message, error } as ErrorEvent);
		},
		emitMessageError(data) {
			workerInstance.onmessageerror?.({ data } as MessageEvent);
		}
	};

	function FakeWorker() {
		return workerInstance;
	}

	vi.stubGlobal('Worker', FakeWorker);
	return ctrl;
}

describe('openWasmSqliteDriver', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('spawns dedicated worker, opens OPFS database, and returns a SqliteDriver', async () => {
		const driver = await openWasmSqliteDriver('arcadia-test-wasm.sqlite3');
		try {
			const rows = await driver.select<{ ok: number }>('SELECT 1 AS ok');
			expect(rows).toEqual([{ ok: 1 }]);
		} finally {
			await driver.close();
		}
	});

	it('persists committed data across close and reopen', async () => {
		const dbName = 'arcadia-test-wasm.sqlite3';
		const first = await openWasmSqliteDriver(dbName);
		await first.execute('CREATE TABLE IF NOT EXISTS persist_test (id TEXT PRIMARY KEY) STRICT');
		await first.execute('DELETE FROM persist_test');
		await first.transaction((tx) =>
			tx.execute('INSERT INTO persist_test (id) VALUES (?)', ['persisted-1'])
		);
		await first.close();

		const second = await openWasmSqliteDriver(dbName);
		try {
			const rows = await second.select<{ id: string }>('SELECT id FROM persist_test');
			expect(rows).toEqual([{ id: 'persisted-1' }]);
		} finally {
			await second.execute('DROP TABLE IF EXISTS persist_test');
			await second.close();
		}
	});

	it('throws DatabaseError when Worker construction fails', async () => {
		class FailingWorker {
			constructor() {
				throw new DOMException('Worker blocked');
			}
		}
		vi.stubGlobal('Worker', FailingWorker);

		const rejection = openWasmSqliteDriver('blocked.sqlite3');
		await expect(rejection).rejects.toThrow(DatabaseError);
		await expect(rejection).rejects.toThrow(/Failed to spawn SQLite worker/);
	});

	it('terminates worker and throws DatabaseError when initial open RPC fails', async () => {
		const ctrl = installFakeWorker((req, c) => {
			queueMicrotask(() => {
				c.emitMessage({ id: req.id, ok: false, message: 'open failed', name: 'OpenError' });
			});
		});

		const rejection = openWasmSqliteDriver('bad.sqlite3');
		await expect(rejection).rejects.toThrow(DatabaseError);
		await expect(rejection).rejects.toThrow(/OpenError: open failed/);
		expect(ctrl.terminate).toHaveBeenCalledTimes(1);
	});
});

describe('WasmSqliteDriver', () => {
	describe('execute (real OPFS)', () => {
		let testDb: TestSqliteDb;
		let db: Database;

		beforeAll(async () => {
			testDb = await createTestSqliteDb('wasm');
			db = testDb.db;
		});

		afterEach(async () => {
			await testDb.reset();
		});

		afterAll(async () => {
			await testDb?.cleanup();
		});

		it('executes parameterized DDL/DML and returns changes and lastInsertRowid', async () => {
			const tree = makeTreeRow();
			const result = await db.execute(`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`, [
				tree.id
			]);

			expect(result.changes).toBe(1);
			expect(typeof result.lastInsertRowid).toBe('bigint');
			await expect(
				db.select<{ id: string }>(`SELECT id FROM ${DbTable.Trees}`)
			).resolves.toEqual([{ id: tree.id }]);
		});

		it('executes statements without params', async () => {
			const result = await db.execute(`DELETE FROM ${DbTable.Trees}`);
			expect(result.changes).toBe(0);
		});

		it('rejects with TransactionError when signal is already aborted before execution', async () => {
			const controller = new AbortController();
			controller.abort('cancelled');

			const rejection = db.execute(
				`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`,
				['t1'],
				controller.signal
			);

			await expect(rejection).rejects.toThrow(TransactionError);
			await expect(rejection).rejects.toThrow(/aborted while queued/);
			await expect(db.select(`SELECT * FROM ${DbTable.Trees}`)).resolves.toEqual([]);
		});

		it('rejects with TransactionError when signal aborts while queued or awaiting worker', async () => {
			const controller = new AbortController();
			const first = db.execute(`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`, ['t1']);
			const second = db.execute(
				`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`,
				['t2'],
				controller.signal
			);
			controller.abort('aborted while queued');

			await expect(first).resolves.toMatchObject({ changes: 1 });
			await expect(second).rejects.toThrow(TransactionError);
			await expect(second).rejects.toThrow(/aborted while queued/);
			await expect(
				db.select<{ id: string }>(`SELECT id FROM ${DbTable.Trees}`)
			).resolves.toEqual([{ id: 't1' }]);
		});

		it('rejects with DatabaseError when worker returns an error response', async () => {
			const rejection = db.execute('INVALID SQL SYNTAX');
			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/SQLite3Error/);
		});
	});

	describe('execute (mocked worker errors)', () => {
		afterEach(() => {
			vi.unstubAllGlobals();
		});

		it('rejects with DatabaseError when called after close', async () => {
			installFakeWorker((req, c) => {
				queueMicrotask(() => c.emitMessage({ id: req.id, ok: true, result: undefined }));
			});
			const driver = await openWasmSqliteDriver('closed-exec.sqlite3');
			await driver.close();

			const rejection = driver.execute('SELECT 1');
			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/connection is closed/);
		});

		it('rejects with DatabaseError when worker.postMessage throws synchronously', async () => {
			const ctrl = installFakeWorker((req, c) => {
				if (req.type === 'open') {
					queueMicrotask(() =>
						c.emitMessage({ id: req.id, ok: true, result: undefined })
					);
				}
			});
			const driver = await openWasmSqliteDriver('post-throw.sqlite3');
			ctrl.postMessage.mockImplementationOnce(() => {
				throw new Error('DataCloneError');
			});

			const rejection = driver.execute('SELECT 1');
			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/Failed to post message/);
		});

		it('rejects with TransactionError when signal aborts while awaiting worker response and ignores stale response', async () => {
			const ctrl = installFakeWorker((req, c) => {
				if (req.type === 'open') {
					queueMicrotask(() =>
						c.emitMessage({ id: req.id, ok: true, result: undefined })
					);
				}
			});
			const driver = await openWasmSqliteDriver('abort-inflight.sqlite3');
			const controller = new AbortController();

			const execPromise = driver.execute('SELECT 1', undefined, controller.signal);
			await Promise.resolve();
			const lastReq = ctrl.posted.at(-1)!;
			controller.abort('timed out');

			await expect(execPromise).rejects.toThrow(TransactionError);
			await expect(execPromise).rejects.toThrow(/SQLite operation aborted/);

			// Late response for the aborted request should be safely ignored.
			ctrl.emitMessage({
				id: lastReq.id,
				ok: true,
				result: { changes: 0, lastInsertRowid: 0 }
			});
		});

		it('cleans up abort listener when signal is provided and operation completes normally', async () => {
			installFakeWorker((req, c) => {
				queueMicrotask(() =>
					c.emitMessage({
						id: req.id,
						ok: true,
						result: { changes: 1, lastInsertRowid: 1 }
					})
				);
			});
			const driver = await openWasmSqliteDriver('signal-ok.sqlite3');
			const controller = new AbortController();
			const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');

			await expect(driver.execute('SELECT 1', undefined, controller.signal)).resolves.toEqual(
				{
					changes: 1,
					lastInsertRowid: 1
				}
			);
			expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
		});
	});

	describe('executeMany', () => {
		let testDb: TestSqliteDb;
		let db: Database;

		beforeAll(async () => {
			testDb = await createTestSqliteDb('wasm');
			db = testDb.db;
		});

		afterEach(async () => {
			await testDb.reset();
		});

		afterAll(async () => {
			await testDb?.cleanup();
		});

		it('executes statement for each parameter set and sums changes', async () => {
			const result = await db.executeMany(`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`, [
				['t1'],
				['t2'],
				['t3']
			]);

			expect(result.changes).toBe(3);
			const rows = await db.select<{ id: string }>(
				`SELECT id FROM ${DbTable.Trees} ORDER BY id`
			);
			expect(rows.map((r) => r.id)).toEqual(['t1', 't2', 't3']);
		});

		it('returns zero changes without failing when paramSets is empty', async () => {
			const result = await db.executeMany(`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`, []);
			expect(result).toEqual({ changes: 0, lastInsertRowid: 0 });
		});

		it('rejects with DatabaseError when a parameter set violates a constraint', async () => {
			const rejection = db.executeMany(`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`, [
				['dup'],
				['dup']
			]);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/SQLITE_CONSTRAINT/);
			// First iteration persisted before second iteration failed because executeMany is not wrapped in a transaction.
			await expect(
				db.select<{ id: string }>(`SELECT id FROM ${DbTable.Trees}`)
			).resolves.toEqual([{ id: 'dup' }]);
		});

		it('rejects with TransactionError when signal aborts before dispatch', async () => {
			const controller = new AbortController();
			controller.abort();

			const rejection = db.executeMany(
				`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`,
				[['t1']],
				controller.signal
			);
			await expect(rejection).rejects.toThrow(TransactionError);
			await expect(rejection).rejects.toThrow(/aborted while queued/);
		});
	});

	describe('select', () => {
		let testDb: TestSqliteDb;
		let db: Database;

		beforeAll(async () => {
			testDb = await createTestSqliteDb('wasm');
			db = testDb.db;
		});

		afterEach(async () => {
			await testDb.reset();
		});

		afterAll(async () => {
			await testDb?.cleanup();
		});

		it('returns typed row objects for parameterized SELECT queries', async () => {
			await db.execute(`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`, ['t1']);
			const rows = await db.select<{ id: string }>(
				`SELECT id FROM ${DbTable.Trees} WHERE id = ?`,
				['t1']
			);

			expect(rows).toEqual([{ id: 't1' }]);
		});

		it('returns empty array when no rows match', async () => {
			const rows = await db.select<{ id: string }>(
				`SELECT id FROM ${DbTable.Trees} WHERE id = ?`,
				['missing']
			);
			expect(rows).toEqual([]);
		});

		it('preserves Uint8Array values for BLOB columns', async () => {
			const bytes = new Uint8Array([10, 20, 30, 40]);
			await db.execute(
				`INSERT INTO ${DbTable.Blobs} (id, mime_type, data) VALUES (?, ?, ?)`,
				['b1', 'application/octet-stream', bytes]
			);

			const rows = await db.select<{ data: Uint8Array }>(
				`SELECT data FROM ${DbTable.Blobs} WHERE id = ?`,
				['b1']
			);

			expect(rows[0]?.data).toBeInstanceOf(Uint8Array);
			expect(Array.from(rows[0]?.data ?? [])).toEqual([10, 20, 30, 40]);
		});

		it('rejects with DatabaseError for invalid SQL', async () => {
			const rejection = db.select('SELECT * FROM missing_table');
			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/no such table/);
		});
	});

	describe('transaction (real OPFS)', () => {
		let testDb: TestSqliteDb;
		let db: Database;

		beforeAll(async () => {
			testDb = await createTestSqliteDb('wasm');
			db = testDb.db;
		});

		afterEach(async () => {
			await testDb.reset();
		});

		afterAll(async () => {
			await testDb?.cleanup();
		});

		it('runs work inside BEGIN IMMEDIATE ... COMMIT and returns callback result', async () => {
			const result = await db.transaction(async (tx) => {
				await tx.execute(`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`, ['tx-1']);
				await tx.executeMany(`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`, [
					['tx-2'],
					['tx-3']
				]);
				return 'committed';
			});

			expect(result).toBe('committed');
			await expect(
				db.select<{ id: string }>(`SELECT id FROM ${DbTable.Trees} ORDER BY id`)
			).resolves.toEqual([{ id: 'tx-1' }, { id: 'tx-2' }, { id: 'tx-3' }]);
		});

		it('serializes concurrent transactions and standalone queries so statements never interleave', async () => {
			const order: string[] = [];

			const p1 = db.transaction(async (tx) => {
				order.push('tx1-start');
				await tx.execute(`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`, ['t1']);
				await new Promise((resolve) => setTimeout(resolve, 25));
				await tx.execute(`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`, ['t2']);
				order.push('tx1-end');
			});

			const p2 = db
				.select<{ id: string }>(`SELECT id FROM ${DbTable.Trees} ORDER BY id`)
				.then((rows) => {
					order.push(`select-${rows.length}`);
					return rows;
				});

			const p3 = db.transaction(async (tx) => {
				order.push('tx2-start');
				await tx.execute(`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`, ['t3']);
				order.push('tx2-end');
			});

			const [, selected] = await Promise.all([p1, p2, p3]);
			expect(selected).toHaveLength(2);
			expect(order).toEqual(['tx1-start', 'tx1-end', 'select-2', 'tx2-start', 'tx2-end']);
		});

		it('rolls back changes and propagates AppError subclasses thrown in work', async () => {
			const err = new CustomAppError('domain error');

			await expect(
				db.transaction(async (tx) => {
					await tx.execute(`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`, [
						'rolled-back'
					]);
					throw err;
				})
			).rejects.toBe(err);

			await expect(db.select(`SELECT * FROM ${DbTable.Trees}`)).resolves.toEqual([]);
		});

		it('rolls back changes and wraps non-AppError failures in DatabaseError', async () => {
			await expect(
				db.transaction(async (tx) => {
					await tx.execute(`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`, [
						'rolled-back'
					]);
					throw new Error('raw failure');
				})
			).rejects.toThrow(DatabaseError);

			await expect(db.select(`SELECT * FROM ${DbTable.Trees}`)).resolves.toEqual([]);
		});

		it('rejects with TransactionError without opening BEGIN IMMEDIATE when signal is already aborted', async () => {
			const controller = new AbortController();
			controller.abort();

			const rejection = db.transaction(async (tx) => {
				await tx.execute(`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`, ['never']);
			}, controller.signal);

			await expect(rejection).rejects.toThrow(TransactionError);
			await expect(rejection).rejects.toThrow(/aborted while queued/);

			await expect(db.select(`SELECT * FROM ${DbTable.Trees}`)).resolves.toEqual([]);
		});

		it('rejects with TransactionError when signal aborts while queued behind an earlier operation', async () => {
			const controller = new AbortController();
			let markStarted!: () => void;
			const started = new Promise<void>((resolve) => {
				markStarted = resolve;
			});
			let releaseFirst!: () => void;
			const first = db.transaction(() => {
				markStarted();
				return new Promise<void>((resolve) => {
					releaseFirst = resolve;
				});
			});
			const second = db.transaction(async (tx) => {
				await tx.execute(`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`, ['never']);
			}, controller.signal);

			await started;
			controller.abort('aborted in queue');
			releaseFirst();

			await expect(first).resolves.toBeUndefined();
			await expect(second).rejects.toThrow(TransactionError);
			await expect(second).rejects.toThrow(/aborted while queued/);
		});

		it('rejects subsequent tx calls with TransactionError after transaction commits or rolls back', async () => {
			let capturedTx!: Parameters<Parameters<Database['transaction']>[0]>[0];
			await db.transaction((tx) => {
				capturedTx = tx;
				return Promise.resolve();
			});

			const execRejection = capturedTx.execute('SELECT 1');
			await expect(execRejection).rejects.toThrow(TransactionError);
			await expect(execRejection).rejects.toThrow(/no longer active/);

			const manyRejection = capturedTx.executeMany('SELECT 1', [['a']]);
			await expect(manyRejection).rejects.toThrow(TransactionError);
			await expect(manyRejection).rejects.toThrow(/no longer active/);

			const selectRejection = capturedTx.select('SELECT 1');
			await expect(selectRejection).rejects.toThrow(TransactionError);
			await expect(selectRejection).rejects.toThrow(/no longer active/);
		});
	});

	describe('transaction (mocked worker edge cases)', () => {
		afterEach(() => {
			vi.useRealTimers();
			vi.unstubAllGlobals();
		});

		it('preserves the original error when ROLLBACK itself fails', async () => {
			installFakeWorker((req, c) => {
				queueMicrotask(() => {
					if (req.type === 'execute' && req.sql === 'ROLLBACK') {
						c.emitMessage({ id: req.id, ok: false, message: 'rollback failed' });
						return;
					}
					c.emitMessage({
						id: req.id,
						ok: true,
						result: { changes: 0, lastInsertRowid: 0 }
					});
				});
			});

			const driver = await openWasmSqliteDriver('rollback-fail.sqlite3');
			const original = new CustomAppError('original failure');

			await expect(driver.transaction(() => Promise.reject(original))).rejects.toBe(original);
		});

		it('times out after SQLITE_OP_TIMEOUT_MS, rolls back, and rejects late tx calls with TransactionError', async () => {
			vi.useFakeTimers();
			const ctrl = installFakeWorker((req, c) => {
				queueMicrotask(() => {
					c.emitMessage({
						id: req.id,
						ok: true,
						result: { changes: 0, lastInsertRowid: 0 }
					});
				});
			});

			const openPromise = openWasmSqliteDriver('timeout.sqlite3');
			await vi.advanceTimersByTimeAsync(0);
			const driver = await openPromise;

			let capturedTx!: Parameters<Parameters<Database['transaction']>[0]>[0];
			const txPromise = driver.transaction((tx) => {
				capturedTx = tx;
				return new Promise(() => {});
			});
			await vi.advanceTimersByTimeAsync(SQLITE_OP_TIMEOUT_MS);
			await expect(txPromise).rejects.toThrow(TransactionError);
			await expect(txPromise).rejects.toThrow(/timed out after/);

			expect(ctrl.posted.some((r) => r.type === 'execute' && r.sql === 'ROLLBACK')).toBe(
				true
			);
			const lateExec = capturedTx.execute('SELECT 1');
			await expect(lateExec).rejects.toThrow(TransactionError);
			await expect(lateExec).rejects.toThrow(/no longer active/);
		});
	});

	describe('worker errors', () => {
		afterEach(() => {
			vi.unstubAllGlobals();
		});

		it('rejects all pending requests with DatabaseError and terminates worker on worker.onerror', async () => {
			const ctrl = installFakeWorker((req, c) => {
				if (req.type === 'open') {
					queueMicrotask(() =>
						c.emitMessage({ id: req.id, ok: true, result: undefined })
					);
				}
			});
			const driver = await openWasmSqliteDriver('onerror.sqlite3');
			const pendingSelect = driver.select('SELECT 1');
			await Promise.resolve();

			ctrl.emitError('worker crashed', new Error('boom'));

			await expect(pendingSelect).rejects.toThrow(DatabaseError);
			await expect(pendingSelect).rejects.toThrow(/unrecoverable error/);
			expect(ctrl.terminate).toHaveBeenCalledTimes(1);
		});

		it('rejects all pending requests with DatabaseError and terminates worker on worker.onmessageerror', async () => {
			const ctrl = installFakeWorker((req, c) => {
				if (req.type === 'open') {
					queueMicrotask(() =>
						c.emitMessage({ id: req.id, ok: true, result: undefined })
					);
				}
			});
			const driver = await openWasmSqliteDriver('onmessageerror.sqlite3');
			const pendingSelect = driver.select('SELECT 1');
			await Promise.resolve();

			ctrl.emitMessageError('corrupt clone');

			await expect(pendingSelect).rejects.toThrow(DatabaseError);
			await expect(pendingSelect).rejects.toThrow(/failed to deserialize/);
			expect(ctrl.terminate).toHaveBeenCalledTimes(1);
		});
	});

	describe('close', () => {
		afterEach(() => {
			vi.useRealTimers();
			vi.unstubAllGlobals();
		});

		it('closes the database gracefully and terminates the worker', async () => {
			const ctrl = installFakeWorker((req, c) => {
				queueMicrotask(() => c.emitMessage({ id: req.id, ok: true, result: undefined }));
			});
			const driver = await openWasmSqliteDriver('close-ok.sqlite3');

			await driver.close();

			expect(ctrl.posted.some((r) => r.type === 'close')).toBe(true);
			expect(ctrl.terminate).toHaveBeenCalledTimes(1);
		});

		it('is idempotent when called multiple times', async () => {
			const ctrl = installFakeWorker((req, c) => {
				queueMicrotask(() => c.emitMessage({ id: req.id, ok: true, result: undefined }));
			});
			const driver = await openWasmSqliteDriver('close-idem.sqlite3');

			await driver.close();
			await driver.close();

			expect(ctrl.terminate).toHaveBeenCalledTimes(1);
		});

		it('terminates the worker after WORKER_CLOSE_TIMEOUT_MS if close RPC hangs', async () => {
			vi.useFakeTimers();
			const ctrl = installFakeWorker((req, c) => {
				if (req.type === 'open') {
					queueMicrotask(() =>
						c.emitMessage({ id: req.id, ok: true, result: undefined })
					);
				}
			});
			const openPromise = openWasmSqliteDriver('close-hang.sqlite3');
			await vi.advanceTimersByTimeAsync(0);
			const driver = await openPromise;

			const closePromise = driver.close();
			await vi.advanceTimersByTimeAsync(500);
			await closePromise;

			expect(ctrl.terminate).toHaveBeenCalledTimes(1);
		});
	});
});
