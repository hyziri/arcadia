import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SQLITE_SLOW_OP_WARN_MS } from '#lib/db-sqlite';
import { DatabaseError } from '#lib/error';

import { makeMockSqliteDriver } from '../common';

describe('getDatabase (non-browser)', () => {
	afterEach(() => {
		vi.resetModules();
		vi.doUnmock('$app/env');
	});

	it('rejects with DatabaseError when called outside a browser', async () => {
		vi.resetModules();
		vi.doMock('$app/env', () => ({ browser: false, dev: false }));
		vi.spyOn(console, 'error').mockImplementation(() => {});

		const { getDatabase } = await import('#lib/db-sqlite');
		const { DatabaseError: FreshDatabaseError } = await import('#lib/error');

		const rejection = getDatabase();
		await expect(rejection).rejects.toThrow(FreshDatabaseError);
		await expect(rejection).rejects.toThrow(/only available in the browser/);
		vi.restoreAllMocks();
	});
});

describe('getDatabase', () => {
	beforeEach(() => {
		vi.resetModules();
		vi.spyOn(console, 'info').mockImplementation(() => {});
		vi.spyOn(console, 'error').mockImplementation(() => {});
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.doUnmock('$app/env');
		vi.doUnmock('../../src/lib/db-sqlite/adapters/wasm');
		vi.doUnmock('../../src/lib/db-sqlite/migrations');
	});

	it('opens the platform driver, applies migrations, and returns the wrapped driver', async () => {
		const mockDriver = makeMockSqliteDriver();
		const openWasmMock = vi.fn().mockResolvedValue(mockDriver);
		const runMigrationsMock = vi.fn().mockResolvedValue(undefined);

		vi.doMock('$app/env', () => ({ browser: true, dev: false }));
		vi.doMock('../../src/lib/db-sqlite/adapters/wasm', () => ({
			openWasmSqliteDriver: openWasmMock
		}));
		vi.doMock('../../src/lib/db-sqlite/migrations', () => ({
			runMigrations: runMigrationsMock
		}));

		const { DATABASE_VERSION, getDatabase } = await import('#lib/db-sqlite');
		const db = await getDatabase();

		expect(openWasmMock).toHaveBeenCalledWith('arcadia.sqlite3');
		expect(runMigrationsMock).toHaveBeenCalledWith(expect.any(Object), DATABASE_VERSION);
		await db.close();
		expect(mockDriver.close).toHaveBeenCalledTimes(1);
	});

	it('returns the same cached database promise across concurrent and sequential calls', async () => {
		const mockDriver = makeMockSqliteDriver();
		const openWasmMock = vi.fn().mockResolvedValue(mockDriver);
		const runMigrationsMock = vi.fn().mockResolvedValue(undefined);

		vi.doMock('$app/env', () => ({ browser: true, dev: false }));
		vi.doMock('../../src/lib/db-sqlite/adapters/wasm', () => ({
			openWasmSqliteDriver: openWasmMock
		}));
		vi.doMock('../../src/lib/db-sqlite/migrations', () => ({
			runMigrations: runMigrationsMock
		}));

		const { getDatabase } = await import('#lib/db-sqlite');
		const [first, second] = await Promise.all([getDatabase(), getDatabase()]);
		const third = await getDatabase();

		expect(first).toBe(second);
		expect(second).toBe(third);
		expect(openWasmMock).toHaveBeenCalledTimes(1);
	});

	it('closes the raw driver, clears cached promise, and wraps non-DatabaseError failures', async () => {
		const mockDriver = makeMockSqliteDriver();
		const openWasmMock = vi
			.fn()
			.mockResolvedValueOnce(mockDriver)
			.mockResolvedValueOnce(mockDriver);
		const runMigrationsMock = vi
			.fn()
			.mockRejectedValueOnce(new Error('unexpected failure'))
			.mockResolvedValueOnce(undefined);

		vi.doMock('$app/env', () => ({ browser: true, dev: false }));
		vi.doMock('../../src/lib/db-sqlite/adapters/wasm', () => ({
			openWasmSqliteDriver: openWasmMock
		}));
		vi.doMock('../../src/lib/db-sqlite/migrations', () => ({
			runMigrations: runMigrationsMock
		}));

		const { getDatabase } = await import('#lib/db-sqlite');
		const { DatabaseError: FreshDatabaseError } = await import('#lib/error');

		const rejection = getDatabase();
		await expect(rejection).rejects.toThrow(FreshDatabaseError);
		await expect(rejection).rejects.toThrow(/Failed to open SQLite database/);
		expect(mockDriver.close).toHaveBeenCalledTimes(1);

		await expect(getDatabase()).resolves.toBeDefined();
		expect(openWasmMock).toHaveBeenCalledTimes(2);
	});

	it('ignores rawDriver.close() failures during open or migration cleanup', async () => {
		const mockDriver = makeMockSqliteDriver({
			close: vi.fn().mockRejectedValue(new Error('close failed'))
		});
		const openWasmMock = vi.fn().mockResolvedValue(mockDriver);
		const runMigrationsMock = vi.fn().mockRejectedValue(new Error('migration failed'));

		vi.doMock('$app/env', () => ({ browser: true, dev: false }));
		vi.doMock('../../src/lib/db-sqlite/adapters/wasm', () => ({
			openWasmSqliteDriver: openWasmMock
		}));
		vi.doMock('../../src/lib/db-sqlite/migrations', () => ({
			runMigrations: runMigrationsMock
		}));

		const { getDatabase } = await import('#lib/db-sqlite');
		const { DatabaseError: FreshDatabaseError } = await import('#lib/error');

		const rejection = getDatabase();
		await expect(rejection).rejects.toThrow(FreshDatabaseError);
		await expect(rejection).rejects.toThrow(/Failed to open SQLite database/);
		expect(mockDriver.close).toHaveBeenCalledTimes(1);
	});

	it('clears cached promise and rethrows DatabaseError unchanged when migration fails', async () => {
		const mockDriver = makeMockSqliteDriver();
		const { DatabaseError: FreshDatabaseError } = await import('#lib/error');
		const migrationError = new FreshDatabaseError('Migration to version 1 failed');
		const openWasmMock = vi.fn().mockResolvedValue(mockDriver);
		const runMigrationsMock = vi.fn().mockRejectedValueOnce(migrationError);

		vi.doMock('$app/env', () => ({ browser: true, dev: false }));
		vi.doMock('../../src/lib/db-sqlite/adapters/wasm', () => ({
			openWasmSqliteDriver: openWasmMock
		}));
		vi.doMock('../../src/lib/db-sqlite/migrations', () => ({
			runMigrations: runMigrationsMock
		}));

		const { getDatabase } = await import('#lib/db-sqlite');

		await expect(getDatabase()).rejects.toBe(migrationError);
		expect(openWasmMock).toHaveBeenCalledTimes(1);
	});
});

describe('wrapDriverWithSlowOpLogging', () => {
	let warnSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
		warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	describe('execute', () => {
		it('delegates execute to the underlying driver without logging when below threshold', async () => {
			const { wrapDriverWithSlowOpLogging } =
				await import('../../src/lib/db-sqlite/database');
			const mockDriver = makeMockSqliteDriver();
			mockDriver.execute.mockResolvedValueOnce({ changes: 1, lastInsertRowid: 5 });
			const wrapped = wrapDriverWithSlowOpLogging(mockDriver);

			const result = await wrapped.execute('INSERT INTO git_tree (id) VALUES (?)', ['t1']);

			expect(result).toEqual({ changes: 1, lastInsertRowid: 5 });
			expect(warnSpy).not.toHaveBeenCalled();
		});

		it('logs slow-operation start and completion warnings when exceeding SQLITE_SLOW_OP_WARN_MS', async () => {
			const { wrapDriverWithSlowOpLogging } =
				await import('../../src/lib/db-sqlite/database');
			const mockDriver = makeMockSqliteDriver();
			let resolveOp!: (value: { changes: number; lastInsertRowid: number }) => void;
			mockDriver.execute.mockImplementation(
				() =>
					new Promise((resolve) => {
						resolveOp = resolve;
					})
			);
			const wrapped = wrapDriverWithSlowOpLogging(mockDriver);

			const promise = wrapped.execute('DELETE FROM git_repo');
			vi.advanceTimersByTime(SQLITE_SLOW_OP_WARN_MS);
			expect(warnSpy).toHaveBeenCalledTimes(1);
			expect(warnSpy).toHaveBeenCalledWith(
				'[db-sqlite/database]',
				'slow sqlite operation',
				expect.objectContaining({
					operation: 'execute',
					thresholdMs: SQLITE_SLOW_OP_WARN_MS,
					sql: 'DELETE FROM git_repo'
				})
			);

			vi.advanceTimersByTime(50);
			resolveOp({ changes: 1, lastInsertRowid: 1 });
			await promise;
			expect(warnSpy).toHaveBeenCalledTimes(2);
			expect(warnSpy).toHaveBeenLastCalledWith(
				'[db-sqlite/database]',
				'slow sqlite operation completed',
				expect.objectContaining({
					operation: 'execute',
					sql: 'DELETE FROM git_repo'
				})
			);
		});

		it.each([
			{
				label: 'redacts single-quoted string literals',
				inputSql: "SELECT * FROM git_repo WHERE id = 'secret-id'",
				expectedSql: "SELECT * FROM git_repo WHERE id = '?'"
			},
			{
				label: 'redacts escaped single quotes inside literals',
				inputSql: "INSERT INTO git_commit (message) VALUES ('it''s secret')",
				expectedSql: "INSERT INTO git_commit (message) VALUES ('?')"
			},
			{
				label: 'collapses multiline whitespace',
				inputSql: 'SELECT   id\n\tFROM   git_repo\n  WHERE id IS NOT NULL',
				expectedSql: 'SELECT id FROM git_repo WHERE id IS NOT NULL'
			},
			{
				label: 'truncates SQL longer than 120 chars',
				inputSql: `SELECT ${'a, '.repeat(45)}id FROM git_repo`,
				expectedSql: `${`SELECT ${'a, '.repeat(45)}id FROM git_repo`.slice(0, 120)}...`
			}
		])('redacts and formats SQL ($label)', async ({ inputSql, expectedSql }) => {
			const { wrapDriverWithSlowOpLogging } =
				await import('../../src/lib/db-sqlite/database');
			const mockDriver = makeMockSqliteDriver();
			let resolveOp!: (value: { changes: number; lastInsertRowid: number }) => void;
			mockDriver.execute.mockImplementation(
				() =>
					new Promise((resolve) => {
						resolveOp = resolve;
					})
			);
			const wrapped = wrapDriverWithSlowOpLogging(mockDriver);

			const promise = wrapped.execute(inputSql);
			vi.advanceTimersByTime(SQLITE_SLOW_OP_WARN_MS);

			expect(warnSpy).toHaveBeenCalledWith(
				'[db-sqlite/database]',
				'slow sqlite operation',
				expect.objectContaining({ sql: expectedSql })
			);

			resolveOp({ changes: 0, lastInsertRowid: 0 });
			await promise;
		});

		it('clears the warning timer and rethrows when execute rejects before threshold', async () => {
			const { wrapDriverWithSlowOpLogging } =
				await import('../../src/lib/db-sqlite/database');
			const mockDriver = makeMockSqliteDriver();
			mockDriver.execute.mockRejectedValueOnce(new DatabaseError('constraint failed'));
			const wrapped = wrapDriverWithSlowOpLogging(mockDriver);

			await expect(
				wrapped.execute('INSERT INTO git_tree (id) VALUES (?)', ['t1'])
			).rejects.toThrow(DatabaseError);

			vi.advanceTimersByTime(SQLITE_SLOW_OP_WARN_MS + 50);
			expect(warnSpy).not.toHaveBeenCalled();
		});

		it('logs completion warning and rethrows when execute rejects after threshold', async () => {
			const { wrapDriverWithSlowOpLogging } =
				await import('../../src/lib/db-sqlite/database');
			const mockDriver = makeMockSqliteDriver();
			let rejectOp!: (reason?: unknown) => void;
			mockDriver.execute.mockImplementation(
				() =>
					new Promise((_resolve, reject) => {
						rejectOp = reject;
					})
			);
			const wrapped = wrapDriverWithSlowOpLogging(mockDriver);

			const promise = wrapped.execute('DELETE FROM git_tree');
			const assertion = expect(promise).rejects.toThrow(DatabaseError);

			vi.advanceTimersByTime(SQLITE_SLOW_OP_WARN_MS + 25);
			rejectOp(new DatabaseError('late failure'));
			await assertion;

			expect(warnSpy).toHaveBeenCalledTimes(2);
		});
	});

	describe('executeMany', () => {
		it('delegates executeMany to the underlying driver without logging when below threshold', async () => {
			const { wrapDriverWithSlowOpLogging } =
				await import('../../src/lib/db-sqlite/database');
			const mockDriver = makeMockSqliteDriver();
			mockDriver.executeMany.mockResolvedValueOnce({ changes: 2, lastInsertRowid: 2 });
			const wrapped = wrapDriverWithSlowOpLogging(mockDriver);

			const result = await wrapped.executeMany('INSERT INTO git_tree (id) VALUES (?)', [
				['a'],
				['b']
			]);

			expect(result).toEqual({ changes: 2, lastInsertRowid: 2 });
			expect(warnSpy).not.toHaveBeenCalled();
		});

		it('logs slow-operation warnings when executeMany exceeds SQLITE_SLOW_OP_WARN_MS', async () => {
			const { wrapDriverWithSlowOpLogging } =
				await import('../../src/lib/db-sqlite/database');
			const mockDriver = makeMockSqliteDriver();
			let resolveOp!: (value: { changes: number; lastInsertRowid: number }) => void;
			mockDriver.executeMany.mockImplementation(
				() =>
					new Promise((resolve) => {
						resolveOp = resolve;
					})
			);
			const wrapped = wrapDriverWithSlowOpLogging(mockDriver);

			const promise = wrapped.executeMany('INSERT INTO git_tree (id) VALUES (?)', [
				['a'],
				['b']
			]);
			vi.advanceTimersByTime(SQLITE_SLOW_OP_WARN_MS);
			resolveOp({ changes: 2, lastInsertRowid: 2 });
			await promise;

			expect(warnSpy).toHaveBeenCalledWith(
				'[db-sqlite/database]',
				'slow sqlite operation',
				expect.objectContaining({ operation: 'executeMany' })
			);
		});

		it('clears the warning timer and rethrows when executeMany rejects', async () => {
			const { wrapDriverWithSlowOpLogging } =
				await import('../../src/lib/db-sqlite/database');
			const mockDriver = makeMockSqliteDriver();
			mockDriver.executeMany.mockRejectedValueOnce(new DatabaseError('batch failed'));
			const wrapped = wrapDriverWithSlowOpLogging(mockDriver);

			await expect(
				wrapped.executeMany('INSERT INTO git_tree (id) VALUES (?)', [['a']])
			).rejects.toThrow(DatabaseError);

			await vi.advanceTimersByTimeAsync(SQLITE_SLOW_OP_WARN_MS + 50);
			expect(warnSpy).not.toHaveBeenCalled();
		});
	});

	describe('select', () => {
		it('delegates select to the underlying driver without logging when below threshold', async () => {
			const { wrapDriverWithSlowOpLogging } =
				await import('../../src/lib/db-sqlite/database');
			const mockDriver = makeMockSqliteDriver();
			mockDriver.select.mockResolvedValueOnce([{ id: 'repo-1' }]);
			const wrapped = wrapDriverWithSlowOpLogging(mockDriver);

			const rows = await wrapped.select<{ id: string }>('SELECT id FROM git_repo');

			expect(rows).toEqual([{ id: 'repo-1' }]);
			expect(warnSpy).not.toHaveBeenCalled();
		});

		it('logs slow-operation warnings when select exceeds SQLITE_SLOW_OP_WARN_MS', async () => {
			const { wrapDriverWithSlowOpLogging } =
				await import('../../src/lib/db-sqlite/database');
			const mockDriver = makeMockSqliteDriver();
			let resolveOp!: (value: object[]) => void;
			mockDriver.select.mockImplementation(
				() =>
					new Promise((resolve) => {
						resolveOp = resolve;
					})
			);
			const wrapped = wrapDriverWithSlowOpLogging(mockDriver);

			const promise = wrapped.select('SELECT id FROM git_repo');
			vi.advanceTimersByTime(SQLITE_SLOW_OP_WARN_MS);
			resolveOp([]);
			await promise;

			expect(warnSpy).toHaveBeenCalledWith(
				'[db-sqlite/database]',
				'slow sqlite operation',
				expect.objectContaining({ operation: 'select' })
			);
		});

		it('clears the warning timer and rethrows when select rejects', async () => {
			const { wrapDriverWithSlowOpLogging } =
				await import('../../src/lib/db-sqlite/database');
			const mockDriver = makeMockSqliteDriver();
			mockDriver.select.mockRejectedValueOnce(new DatabaseError('query failed'));
			const wrapped = wrapDriverWithSlowOpLogging(mockDriver);

			await expect(wrapped.select('SELECT id FROM git_repo')).rejects.toThrow(DatabaseError);

			await vi.advanceTimersByTimeAsync(SQLITE_SLOW_OP_WARN_MS + 50);
			expect(warnSpy).not.toHaveBeenCalled();
		});
	});

	describe('transaction', () => {
		it('forwards signal and wraps the transaction-scoped executor with slow-operation logging', async () => {
			const { wrapDriverWithSlowOpLogging } =
				await import('../../src/lib/db-sqlite/database');
			const mockDriver = makeMockSqliteDriver();
			const controller = new AbortController();
			const wrapped = wrapDriverWithSlowOpLogging(mockDriver);

			const result = await wrapped.transaction(async (tx) => {
				await tx.execute('INSERT INTO git_tree (id) VALUES (?)', ['t1']);
				return 'ok';
			}, controller.signal);

			expect(result).toBe('ok');
			expect(mockDriver.transaction).toHaveBeenCalledWith(
				expect.any(Function),
				controller.signal
			);
			expect(mockDriver.txExecutor.execute).toHaveBeenCalledTimes(1);
			expect(warnSpy).not.toHaveBeenCalled();
		});

		it('logs slow-operation warnings for slow queries executed inside the transaction callback', async () => {
			const { wrapDriverWithSlowOpLogging } =
				await import('../../src/lib/db-sqlite/database');
			const mockDriver = makeMockSqliteDriver();
			let resolveOp!: (value: object[]) => void;
			mockDriver.txExecutor.select.mockImplementation(
				() =>
					new Promise((resolve) => {
						resolveOp = resolve;
					})
			);
			const wrapped = wrapDriverWithSlowOpLogging(mockDriver);

			const promise = wrapped.transaction((tx) => tx.select('SELECT id FROM git_repo'));
			await Promise.resolve();
			vi.advanceTimersByTime(SQLITE_SLOW_OP_WARN_MS);
			resolveOp([]);
			await promise;

			expect(warnSpy).toHaveBeenCalledWith(
				'[db-sqlite/database]',
				'slow sqlite operation',
				expect.objectContaining({ operation: 'select' })
			);
		});

		it('propagates errors thrown by the underlying driver transaction', async () => {
			const { wrapDriverWithSlowOpLogging } =
				await import('../../src/lib/db-sqlite/database');
			const txError = new DatabaseError('tx aborted');
			const mockDriver = makeMockSqliteDriver({
				transaction: vi.fn().mockRejectedValueOnce(txError)
			});
			const wrapped = wrapDriverWithSlowOpLogging(mockDriver);

			await expect(wrapped.transaction(() => Promise.resolve('nope'))).rejects.toBe(txError);
		});
	});

	describe('close', () => {
		it('delegates close to the underlying driver', async () => {
			const { wrapDriverWithSlowOpLogging } =
				await import('../../src/lib/db-sqlite/database');
			const mockDriver = makeMockSqliteDriver();
			const wrapped = wrapDriverWithSlowOpLogging(mockDriver);

			await wrapped.close();

			expect(mockDriver.close).toHaveBeenCalledTimes(1);
		});
	});
});
