import { describe, expect, it } from 'vitest';

import { withTransaction, type Transaction } from '#lib/db-sqlite';
import { AppError, DatabaseError, TransactionError } from '#lib/error';

import { makeMockSqliteDriver, makeMockSqliteExecutor } from '../common';

class CustomAppError extends AppError {}

describe('withTransaction', () => {
	it('opens a readwrite transaction, passes Transaction handle, and resolves callback result', async () => {
		const driver = makeMockSqliteDriver();

		const result = await withTransaction(driver, 'readwrite', undefined, async (tx) => {
			await tx.executor.execute('INSERT INTO git_tree (id) VALUES (?)', ['tree-1']);
			return 'committed';
		});

		expect(result).toBe('committed');
		expect(driver.transaction).toHaveBeenCalledTimes(1);
		expect(driver.txExecutor.execute).toHaveBeenCalledWith(
			'INSERT INTO git_tree (id) VALUES (?)',
			['tree-1']
		);
	});

	it('opens a readonly transaction when requested', async () => {
		const driver = makeMockSqliteDriver();
		driver.txExecutor.select.mockResolvedValueOnce([{ id: 'repo-1' }]);

		const result = await withTransaction(driver, 'readonly', undefined, async (tx) => {
			expect(tx.mode).toBe('readonly');
			return tx.executor.select<{ id: string }>('SELECT id FROM git_repo');
		});

		expect(result).toEqual([{ id: 'repo-1' }]);
		expect(driver.transaction).toHaveBeenCalledTimes(1);
	});

	it('reuses a caller-supplied readwrite transaction without opening a new driver transaction', async () => {
		const driver = makeMockSqliteDriver();
		const outerTx: Transaction<'readwrite'> = {
			mode: 'readwrite',
			executor: makeMockSqliteExecutor()
		};

		const result = await withTransaction(driver, 'readwrite', outerTx, async (tx) => {
			expect(tx).toBe(outerTx);
			await tx.executor.execute('DELETE FROM git_tree');
			return 42;
		});

		expect(result).toBe(42);
		expect(driver.transaction).not.toHaveBeenCalled();
		expect(outerTx.executor.execute).toHaveBeenCalledWith('DELETE FROM git_tree');
	});

	it('reuses a caller-supplied readonly transaction for readonly work', async () => {
		const driver = makeMockSqliteDriver();
		const outerTx: Transaction<'readonly'> = {
			mode: 'readonly',
			executor: makeMockSqliteExecutor()
		};

		const result = await withTransaction(driver, 'readonly', outerTx, (tx) => {
			expect(tx).toBe(outerTx);
			return Promise.resolve('ok');
		});

		expect(result).toBe('ok');
		expect(driver.transaction).not.toHaveBeenCalled();
	});

	it('reuses a caller-supplied readwrite transaction for readonly work', async () => {
		const driver = makeMockSqliteDriver();
		const outerTx: Transaction<'readwrite'> = {
			mode: 'readwrite',
			executor: makeMockSqliteExecutor()
		};

		const result = await withTransaction(driver, 'readonly', outerTx, (tx) => {
			expect(tx).toBe(outerTx);
			return Promise.resolve('read-in-rw');
		});

		expect(result).toBe('read-in-rw');
		expect(driver.transaction).not.toHaveBeenCalled();
	});

	it('forwards optional AbortSignal to db.transaction when opening a new transaction', async () => {
		const driver = makeMockSqliteDriver();
		const controller = new AbortController();

		await withTransaction(
			driver,
			'readwrite',
			undefined,
			() => Promise.resolve('done'),
			controller.signal
		);

		expect(driver.transaction).toHaveBeenCalledWith(expect.any(Function), controller.signal);
	});

	it('throws TransactionError when reusing a readonly transaction for readwrite work', async () => {
		const driver = makeMockSqliteDriver();
		const readonlyTx: Transaction<'readonly'> = {
			mode: 'readonly',
			executor: makeMockSqliteExecutor()
		};

		const rejection = withTransaction(driver, 'readwrite', readonlyTx, () =>
			Promise.resolve('unreachable')
		);

		await expect(rejection).rejects.toThrow(TransactionError);
		await expect(rejection).rejects.toThrow(/readonly transaction/);
		expect(driver.transaction).not.toHaveBeenCalled();
	});

	it('propagates AppError subclasses thrown inside work unchanged', async () => {
		const driver = makeMockSqliteDriver();
		const custom = new CustomAppError('domain failure');

		const rejection = withTransaction(driver, 'readwrite', undefined, () =>
			Promise.reject(custom)
		);

		await expect(rejection).rejects.toBe(custom);
	});

	it('wraps non-AppError failures in DatabaseError', async () => {
		const driver = makeMockSqliteDriver();
		const raw = new Error('unexpected driver failure');

		const rejection = withTransaction(driver, 'readwrite', undefined, () =>
			Promise.reject(raw)
		);

		await expect(rejection).rejects.toThrow(DatabaseError);
		await expect(rejection).rejects.toThrow(/SQLite transaction failed/);
	});
});
