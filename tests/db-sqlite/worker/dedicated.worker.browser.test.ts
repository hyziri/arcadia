import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ExecuteResult } from '#lib/db-sqlite';

import type {
	WorkerRequest,
	WorkerRequestPayload,
	WorkerResponse
} from '../../../src/lib/db-sqlite/worker/protocol';

const WORKER_TEST_DB = 'arcadia-test-dedicated.sqlite3';

function spawnDedicatedWorker(): {
	worker: Worker;
	send: (payload: WorkerRequestPayload) => Promise<WorkerResponse>;
} {
	const worker = new Worker(
		new URL('../../../src/lib/db-sqlite/worker/dedicated.worker.ts', import.meta.url),
		{ type: 'module' }
	);
	let nextId = 1;
	const pending = new Map<number, (response: WorkerResponse) => void>();

	worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
		const resolver = pending.get(event.data.id);
		if (resolver !== undefined) {
			pending.delete(event.data.id);
			resolver(event.data);
		}
	};

	const send = (payload: WorkerRequestPayload): Promise<WorkerResponse> => {
		const id = nextId++;
		const request: WorkerRequest = { ...payload, id };
		return new Promise((resolve) => {
			pending.set(id, resolve);
			worker.postMessage(request);
		});
	};

	return { worker, send };
}

describe('dedicated.worker', () => {
	let activeWorker: Worker | undefined;

	afterEach(() => {
		activeWorker?.terminate();
		activeWorker = undefined;
	});

	describe('open', () => {
		it('opens the database and posts { ok: true, result: undefined } with correlated id', async () => {
			const { worker, send } = spawnDedicatedWorker();
			activeWorker = worker;

			const res = await send({ type: 'open', dbName: WORKER_TEST_DB });
			expect(res).toEqual({ id: 1, ok: true, result: undefined });
			await send({ type: 'close' });
		});
	});

	describe('execute', () => {
		it('executes statement via engine.execute and posts ExecuteResult with correlated id', async () => {
			const { worker, send } = spawnDedicatedWorker();
			activeWorker = worker;
			await send({ type: 'open', dbName: WORKER_TEST_DB });

			const createRes = await send({
				type: 'execute',
				sql: 'CREATE TABLE IF NOT EXISTS w_exec (id TEXT PRIMARY KEY) STRICT'
			});
			const insertRes = await send({
				type: 'execute',
				sql: 'INSERT OR REPLACE INTO w_exec (id) VALUES (?)',
				params: ['row-1']
			});

			expect(createRes.ok).toBe(true);
			expect(insertRes.id).toBe(3);
			expect(insertRes.ok).toBe(true);
			if (insertRes.ok) {
				const result = insertRes.result as ExecuteResult;
				expect(result.changes).toBe(1);
				expect(typeof result.lastInsertRowid).toBe('bigint');
			}

			const selectRes = await send({ type: 'select', sql: 'SELECT id FROM w_exec' });
			expect(selectRes).toEqual({ id: 4, ok: true, result: [{ id: 'row-1' }] });

			await send({ type: 'execute', sql: 'DROP TABLE IF EXISTS w_exec' });
			await send({ type: 'close' });
		});

		it('posts { ok: false, message, name } when engine.execute throws', async () => {
			const { worker, send } = spawnDedicatedWorker();
			activeWorker = worker;

			const res = await send({ type: 'execute', sql: 'SELECT 1' });
			expect(res).toEqual({
				id: 1,
				ok: false,
				message: 'SQLite database is not open',
				name: 'Error'
			});
		});
	});

	describe('executeMany', () => {
		it('executes batch via engine.executeMany and posts ExecuteResult with correlated id', async () => {
			const { worker, send } = spawnDedicatedWorker();
			activeWorker = worker;
			await send({ type: 'open', dbName: WORKER_TEST_DB });
			await send({
				type: 'execute',
				sql: 'CREATE TABLE IF NOT EXISTS w_many (id TEXT PRIMARY KEY) STRICT'
			});
			await send({ type: 'execute', sql: 'DELETE FROM w_many' });

			const res = await send({
				type: 'executeMany',
				sql: 'INSERT INTO w_many (id) VALUES (?)',
				paramSets: [['a'], ['b']]
			});

			expect(res.id).toBe(4);
			expect(res.ok).toBe(true);
			if (res.ok) {
				const result = res.result as ExecuteResult;
				expect(result.changes).toBe(2);
				expect(typeof result.lastInsertRowid).toBe('bigint');
			}

			const selectRes = await send({
				type: 'select',
				sql: 'SELECT id FROM w_many ORDER BY id'
			});
			expect(selectRes).toEqual({
				id: 5,
				ok: true,
				result: [{ id: 'a' }, { id: 'b' }]
			});

			await send({ type: 'execute', sql: 'DROP TABLE IF EXISTS w_many' });
			await send({ type: 'close' });
		});

		it('posts { ok: false, message, name } when engine.executeMany throws', async () => {
			const { worker, send } = spawnDedicatedWorker();
			activeWorker = worker;

			const res = await send({
				type: 'executeMany',
				sql: 'INSERT INTO w_many (id) VALUES (?)',
				paramSets: [['a']]
			});

			expect(res).toEqual({
				id: 1,
				ok: false,
				message: 'SQLite database is not open',
				name: 'Error'
			});
		});
	});

	describe('select', () => {
		it('queries rows via engine.select and posts rows with correlated id', async () => {
			const { worker, send } = spawnDedicatedWorker();
			activeWorker = worker;
			await send({ type: 'open', dbName: WORKER_TEST_DB });

			const res = await send({ type: 'select', sql: 'SELECT ? AS val', params: [42] });

			expect(res).toEqual({ id: 2, ok: true, result: [{ val: 42 }] });
			await send({ type: 'close' });
		});

		it('posts { ok: false, message, name } when engine.select throws', async () => {
			const { worker, send } = spawnDedicatedWorker();
			activeWorker = worker;

			const res = await send({ type: 'select', sql: 'SELECT 1' });

			expect(res).toEqual({
				id: 1,
				ok: false,
				message: 'SQLite database is not open',
				name: 'Error'
			});
		});
	});

	describe('close', () => {
		it('closes the engine and posts { ok: true, result: undefined } with correlated id', async () => {
			const { worker, send } = spawnDedicatedWorker();
			activeWorker = worker;
			await send({ type: 'open', dbName: WORKER_TEST_DB });

			const res = await send({ type: 'close' });
			expect(res).toEqual({ id: 2, ok: true, result: undefined });
		});
	});

	describe('messageQueue', () => {
		it('serializes concurrent incoming messages so queries wait for open to settle', async () => {
			const { worker, send } = spawnDedicatedWorker();
			activeWorker = worker;

			const [openRes, selectRes] = await Promise.all([
				send({ type: 'open', dbName: WORKER_TEST_DB }),
				send({ type: 'select', sql: 'SELECT 1 AS ready' })
			]);

			expect(openRes).toEqual({ id: 1, ok: true, result: undefined });
			expect(selectRes).toEqual({ id: 2, ok: true, result: [{ ready: 1 }] });
			await send({ type: 'close' });
		});
	});
});

describe('dedicated.worker (error serialization)', () => {
	const posted: WorkerResponse[] = [];
	const mockEngine = {
		open: vi.fn(),
		execute: vi.fn(),
		executeMany: vi.fn(),
		select: vi.fn(),
		close: vi.fn()
	};
	const fakeSelf = {
		onmessage: null as ((event: MessageEvent<WorkerRequest>) => void) | null,
		postMessage: vi.fn((res: WorkerResponse) => {
			posted.push(res);
		})
	};

	beforeAll(async () => {
		vi.stubGlobal('self', fakeSelf);
		vi.doMock('../../../src/lib/db-sqlite/worker/sqlite-worker', () => ({
			SqliteWorkerEngine: class {
				open = mockEngine.open;
				execute = mockEngine.execute;
				executeMany = mockEngine.executeMany;
				select = mockEngine.select;
				close = mockEngine.close;
			}
		}));
		await import('../../../src/lib/db-sqlite/worker/dedicated.worker');
	});

	afterEach(() => {
		posted.length = 0;
		mockEngine.open.mockReset();
		mockEngine.execute.mockReset();
		mockEngine.executeMany.mockReset();
		mockEngine.select.mockReset();
		mockEngine.close.mockReset();
	});

	afterAll(() => {
		vi.doUnmock('../../../src/lib/db-sqlite/worker/sqlite-worker');
		vi.unstubAllGlobals();
	});

	it('dispatches open, executeMany, select, and close and posts { ok: true, result }', async () => {
		mockEngine.open.mockResolvedValueOnce(undefined);
		mockEngine.executeMany.mockReturnValueOnce({ changes: 2, lastInsertRowid: 2 });
		mockEngine.select.mockReturnValueOnce([{ id: 'a' }]);

		fakeSelf.onmessage?.(
			new MessageEvent<WorkerRequest>('message', {
				data: { id: 1, type: 'open', dbName: 'ok.sqlite3' }
			})
		);
		fakeSelf.onmessage?.(
			new MessageEvent<WorkerRequest>('message', {
				data: {
					id: 2,
					type: 'executeMany',
					sql: 'INSERT INTO t VALUES (?)',
					paramSets: [['a'], ['b']]
				}
			})
		);
		fakeSelf.onmessage?.(
			new MessageEvent<WorkerRequest>('message', {
				data: { id: 3, type: 'select', sql: 'SELECT id FROM t', params: [] }
			})
		);
		fakeSelf.onmessage?.(
			new MessageEvent<WorkerRequest>('message', {
				data: { id: 4, type: 'close' }
			})
		);

		await vi.waitFor(() => expect(posted).toHaveLength(4));

		expect(posted).toEqual([
			{ id: 1, ok: true, result: undefined },
			{ id: 2, ok: true, result: { changes: 2, lastInsertRowid: 2 } },
			{ id: 3, ok: true, result: [{ id: 'a' }] },
			{ id: 4, ok: true, result: undefined }
		]);
		expect(mockEngine.close).toHaveBeenCalledTimes(1);
	});

	it('posts { ok: false, message, name } when engine.open rejects', async () => {
		mockEngine.open.mockRejectedValueOnce(new TypeError('OPFS denied'));

		fakeSelf.onmessage?.({
			data: { id: 7, type: 'open', dbName: 'bad.sqlite3' }
		} as MessageEvent<WorkerRequest>);
		await vi.waitFor(() => expect(posted).toHaveLength(1));

		expect(posted[0]).toEqual({
			id: 7,
			ok: false,
			message: 'OPFS denied',
			name: 'TypeError'
		});
	});

	it('posts { ok: false, message: String(error), name: undefined } when a non-Error value is thrown', async () => {
		mockEngine.execute.mockImplementationOnce(() => {
			// eslint-disable-next-line @typescript-eslint/only-throw-error
			throw 'raw-string-failure';
		});

		fakeSelf.onmessage?.({
			data: { id: 9, type: 'execute', sql: 'SELECT 1' }
		} as MessageEvent<WorkerRequest>);
		await vi.waitFor(() => expect(posted).toHaveLength(1));

		expect(posted[0]).toEqual({
			id: 9,
			ok: false,
			message: 'raw-string-failure',
			name: undefined
		});
	});
});
