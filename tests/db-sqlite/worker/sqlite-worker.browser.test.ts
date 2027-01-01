import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => ({
	exec: vi.fn(),
	prepare: vi.fn(),
	changes: vi.fn(),
	close: vi.fn(),
	lastInsertRowid: vi.fn(),
	installOpfsSAHPoolVfs: vi.fn()
}));

vi.mock('@sqlite.org/sqlite-wasm', () => ({
	default: vi.fn(() =>
		Promise.resolve({
			installOpfsSAHPoolVfs: mockState.installOpfsSAHPoolVfs,
			capi: {
				sqlite3_last_insert_rowid: mockState.lastInsertRowid
			}
		})
	)
}));

import { SQLITE_OP_TIMEOUT_MS } from '#lib/db-sqlite';

import { SqliteWorkerEngine } from '../../../src/lib/db-sqlite/worker/sqlite-worker';

function makeMockStmt() {
	return {
		bind: vi.fn(),
		clearBindings: vi.fn(),
		step: vi.fn(() => false),
		reset: vi.fn(),
		get: vi.fn(() => ({})),
		finalize: vi.fn()
	};
}

describe('SqliteWorkerEngine', () => {
	let engine: SqliteWorkerEngine;

	beforeEach(() => {
		engine = new SqliteWorkerEngine();
		mockState.exec.mockReset();
		mockState.prepare.mockReset();
		mockState.changes.mockReset().mockReturnValue(0);
		mockState.close.mockReset();
		mockState.lastInsertRowid.mockReset().mockReturnValue(0n);
		mockState.installOpfsSAHPoolVfs.mockReset().mockImplementation(() =>
			Promise.resolve({
				OpfsSAHPoolDb: class {
					exec = mockState.exec;
					prepare = mockState.prepare;
					changes = mockState.changes;
					close = mockState.close;
				}
			})
		);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	describe('open', () => {
		it('initializes sqlite-wasm, installs opfs-sahpool VFS, and enables foreign_keys and busy_timeout', async () => {
			await engine.open('arcadia.sqlite3');

			expect(mockState.installOpfsSAHPoolVfs).toHaveBeenCalledWith({
				name: 'arcadia-opfs',
				preserveOnInitFailure: true,
				forceReinitIfPreviouslyFailed: false
			});
			expect(mockState.exec).toHaveBeenNthCalledWith(1, 'PRAGMA foreign_keys = ON;');
			expect(mockState.exec).toHaveBeenNthCalledWith(
				2,
				`PRAGMA busy_timeout = ${SQLITE_OP_TIMEOUT_MS};`
			);
		});

		it('returns early without reopening when already open', async () => {
			await engine.open('arcadia.sqlite3');
			await engine.open('arcadia.sqlite3');

			expect(mockState.installOpfsSAHPoolVfs).toHaveBeenCalledTimes(1);
		});

		it('retries installOpfsSAHPoolVfs with preserveOnInitFailure and forceReinitIfPreviouslyFailed on transient failure', async () => {
			vi.useFakeTimers();
			let attempt = 0;
			mockState.installOpfsSAHPoolVfs.mockImplementation((opts: unknown) => {
				attempt++;
				if (attempt === 1) {
					return Promise.reject(new Error('NoModificationAllowedError'));
				}
				return Promise.resolve({
					OpfsSAHPoolDb: class {
						exec = mockState.exec;
						prepare = mockState.prepare;
						changes = mockState.changes;
						close = mockState.close;
					},
					opts
				});
			});

			const openPromise = engine.open('retry.sqlite3');
			await vi.advanceTimersByTimeAsync(100);
			await openPromise;

			expect(mockState.installOpfsSAHPoolVfs).toHaveBeenCalledTimes(2);
			expect(mockState.installOpfsSAHPoolVfs).toHaveBeenNthCalledWith(1, {
				name: 'arcadia-opfs',
				preserveOnInitFailure: true,
				forceReinitIfPreviouslyFailed: false
			});
			expect(mockState.installOpfsSAHPoolVfs).toHaveBeenNthCalledWith(2, {
				name: 'arcadia-opfs',
				preserveOnInitFailure: true,
				forceReinitIfPreviouslyFailed: true
			});
		});

		it('throws after exhausting OPFS_OPEN_MAX_ATTEMPTS', async () => {
			vi.useFakeTimers();
			const persistentError = new Error('OPFS locked');
			mockState.installOpfsSAHPoolVfs.mockRejectedValue(persistentError);

			const openPromise = engine.open('locked.sqlite3');
			const assertion = expect(openPromise).rejects.toBe(persistentError);

			await vi.advanceTimersByTimeAsync(100 + 200);
			await assertion;
			expect(mockState.installOpfsSAHPoolVfs).toHaveBeenCalledTimes(3);
		});

		it('closes the opened database handle if PRAGMA setup throws', async () => {
			mockState.exec.mockImplementationOnce(() => {
				throw new Error('PRAGMA failed');
			});

			await expect(engine.open('bad-pragma.sqlite3')).rejects.toThrow('PRAGMA failed');
			expect(mockState.close).toHaveBeenCalledTimes(1);
		});
	});

	describe('execute', () => {
		it('prepares, binds positional params, steps, finalizes, and returns changes and lastInsertRowid', async () => {
			const stmt = makeMockStmt();
			mockState.prepare.mockReturnValue(stmt);
			mockState.changes.mockReturnValue(1);
			mockState.lastInsertRowid.mockReturnValue(42n);
			await engine.open('exec.sqlite3');

			const result = engine.execute('INSERT INTO git_tree (id) VALUES (?)', ['t1']);

			expect(mockState.prepare).toHaveBeenCalledWith('INSERT INTO git_tree (id) VALUES (?)');
			expect(stmt.bind).toHaveBeenCalledWith(['t1']);
			expect(stmt.step).toHaveBeenCalledTimes(1);
			expect(stmt.finalize).toHaveBeenCalledTimes(1);
			expect(result).toEqual({ changes: 1, lastInsertRowid: 42n });
		});

		it('executes statement without binding when params is omitted or empty', async () => {
			const stmt = makeMockStmt();
			mockState.prepare.mockReturnValue(stmt);
			await engine.open('exec-no-params.sqlite3');

			engine.execute('DELETE FROM git_tree');
			engine.execute('DELETE FROM git_tree', []);

			expect(stmt.bind).not.toHaveBeenCalled();
			expect(stmt.finalize).toHaveBeenCalledTimes(2);
		});

		it('throws when called before open', () => {
			expect(() => engine.execute('SELECT 1')).toThrow(/not open/);
		});

		it('finalizes statement and rethrows on SQL or constraint error', async () => {
			const stmt = makeMockStmt();
			stmt.step.mockImplementation(() => {
				throw new Error('SQLITE_CONSTRAINT');
			});
			mockState.prepare.mockReturnValue(stmt);
			await engine.open('exec-err.sqlite3');

			expect(() => engine.execute('INSERT INTO git_tree (id) VALUES (?)', ['dup'])).toThrow(
				'SQLITE_CONSTRAINT'
			);
			expect(stmt.finalize).toHaveBeenCalledTimes(1);
		});
	});

	describe('executeMany', () => {
		it('reuses prepared statement across paramSets and returns summed changes', async () => {
			const stmt = makeMockStmt();
			mockState.prepare.mockReturnValue(stmt);
			mockState.changes.mockReturnValue(1);
			mockState.lastInsertRowid.mockReturnValue(2n);
			await engine.open('exec-many.sqlite3');

			const result = engine.executeMany('INSERT INTO git_tree (id) VALUES (?)', [
				['t1'],
				['t2']
			]);

			expect(mockState.prepare).toHaveBeenCalledTimes(1);
			expect(stmt.step).toHaveBeenCalledTimes(2);
			expect(stmt.reset).toHaveBeenCalledTimes(2);
			expect(stmt.finalize).toHaveBeenCalledTimes(1);
			expect(result).toEqual({ changes: 2, lastInsertRowid: 2n });
		});

		it('returns zero changes immediately when paramSets is empty', async () => {
			await engine.open('exec-many-empty.sqlite3');

			const result = engine.executeMany('INSERT INTO git_tree (id) VALUES (?)', []);

			expect(mockState.prepare).not.toHaveBeenCalled();
			expect(result).toEqual({ changes: 0, lastInsertRowid: 0 });
		});

		it('clears bindings and resets statement across iterations with varying or empty paramSets', async () => {
			const stmt = makeMockStmt();
			mockState.prepare.mockReturnValue(stmt);
			await engine.open('exec-many-vary.sqlite3');

			engine.executeMany('INSERT INTO git_tree (id) VALUES (?)', [['t1'], []]);

			expect(stmt.clearBindings).toHaveBeenCalledTimes(2);
			expect(stmt.bind).toHaveBeenCalledTimes(1);
			expect(stmt.bind).toHaveBeenCalledWith(['t1']);
			expect(stmt.reset).toHaveBeenCalledTimes(2);
		});

		it('throws when called before open', () => {
			expect(() =>
				engine.executeMany('INSERT INTO git_tree (id) VALUES (?)', [['t1']])
			).toThrow(/not open/);
		});

		it('finalizes statement and rethrows on failure mid-batch', async () => {
			const stmt = makeMockStmt();
			stmt.step
				.mockImplementationOnce(() => false)
				.mockImplementationOnce(() => {
					throw new Error('SQLITE_CONSTRAINT');
				});
			mockState.prepare.mockReturnValue(stmt);
			await engine.open('exec-many-err.sqlite3');

			expect(() =>
				engine.executeMany('INSERT INTO git_tree (id) VALUES (?)', [['t1'], ['t1']])
			).toThrow('SQLITE_CONSTRAINT');
			expect(stmt.finalize).toHaveBeenCalledTimes(1);
		});
	});

	describe('select', () => {
		it('prepares, binds params, steps through all rows, and returns row objects', async () => {
			const stmt = makeMockStmt();
			stmt.step
				.mockReturnValueOnce(true)
				.mockReturnValueOnce(true)
				.mockReturnValueOnce(false);
			stmt.get.mockReturnValueOnce({ id: 'a' }).mockReturnValueOnce({ id: 'b' });
			mockState.prepare.mockReturnValue(stmt);
			await engine.open('select.sqlite3');

			const rows = engine.select<{ id: string }>('SELECT id FROM git_tree WHERE id != ?', [
				'z'
			]);

			expect(stmt.bind).toHaveBeenCalledWith(['z']);
			expect(stmt.finalize).toHaveBeenCalledTimes(1);
			expect(rows).toEqual([{ id: 'a' }, { id: 'b' }]);
		});

		it('returns empty array when query yields no rows', async () => {
			const stmt = makeMockStmt();
			mockState.prepare.mockReturnValue(stmt);
			await engine.open('select-empty.sqlite3');

			expect(engine.select('SELECT id FROM git_tree')).toEqual([]);
		});

		it('executes query without binding when params is omitted or empty', async () => {
			const stmt = makeMockStmt();
			mockState.prepare.mockReturnValue(stmt);
			await engine.open('select-no-params.sqlite3');

			engine.select('SELECT id FROM git_tree');
			engine.select('SELECT id FROM git_tree', []);

			expect(stmt.bind).not.toHaveBeenCalled();
		});

		it('throws when called before open', () => {
			expect(() => engine.select('SELECT 1')).toThrow(/not open/);
		});

		it('finalizes statement and rethrows on invalid SQL', async () => {
			const stmt = makeMockStmt();
			stmt.step.mockImplementation(() => {
				throw new Error('SQL error');
			});
			mockState.prepare.mockReturnValue(stmt);
			await engine.open('select-err.sqlite3');

			expect(() => engine.select('SELECT bad')).toThrow('SQL error');
			expect(stmt.finalize).toHaveBeenCalledTimes(1);
		});
	});

	describe('close', () => {
		it('closes the open database handle and resets internal references', async () => {
			await engine.open('close.sqlite3');
			engine.close();

			expect(mockState.close).toHaveBeenCalledTimes(1);
			expect(() => engine.select('SELECT 1')).toThrow(/not open/);
		});

		it('is a no-op when already closed', () => {
			engine.close();
			expect(mockState.close).not.toHaveBeenCalled();
		});
	});
});
