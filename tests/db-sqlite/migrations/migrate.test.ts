import { describe, expect, it } from 'vitest';

import { runMigrations } from '../../../src/lib/db-sqlite/migrations';
import { DatabaseError } from '#lib/error';

import { makeMockSqliteDriver } from '../../common';

describe('runMigrations', () => {
	it('runs pending migrations inside driver.transaction and updates PRAGMA user_version', async () => {
		const driver = makeMockSqliteDriver();
		driver.select.mockResolvedValueOnce([{ user_version: 0 }]);
		driver.txExecutor.select.mockResolvedValueOnce([{ user_version: 0 }]);

		await runMigrations(driver, 1);

		expect(driver.select).toHaveBeenCalledWith('PRAGMA user_version');
		expect(driver.transaction).toHaveBeenCalledTimes(1);
		expect(driver.txExecutor.select).toHaveBeenCalledWith('PRAGMA user_version');
		expect(driver.txExecutor.execute).toHaveBeenCalledWith('PRAGMA user_version = 1');
	});

	it('returns early without opening a transaction when targetVersion <= stored user_version', async () => {
		const driver = makeMockSqliteDriver();
		driver.select.mockResolvedValueOnce([{ user_version: 1 }]);

		await runMigrations(driver, 1);

		expect(driver.transaction).not.toHaveBeenCalled();
	});

	it('skips a migration inside the transaction if another caller already bumped user_version', async () => {
		const driver = makeMockSqliteDriver();
		driver.select.mockResolvedValueOnce([]);
		driver.txExecutor.select.mockResolvedValueOnce([{ user_version: 1 }]);

		await runMigrations(driver, 1);

		expect(driver.transaction).toHaveBeenCalledTimes(1);
		expect(driver.txExecutor.execute).not.toHaveBeenCalled();
	});

	it('skips migrations newer than targetVersion', async () => {
		const driver = makeMockSqliteDriver();
		driver.select.mockResolvedValueOnce([{ user_version: -1 }]);

		await runMigrations(driver, 0);

		expect(driver.transaction).not.toHaveBeenCalled();
	});

	it('wraps migration failures in DatabaseError with the target version', async () => {
		const driver = makeMockSqliteDriver();
		driver.select.mockResolvedValueOnce([{ user_version: 0 }]);
		driver.txExecutor.select.mockResolvedValueOnce([{ user_version: 0 }]);
		driver.txExecutor.execute.mockRejectedValueOnce(new Error('DDL syntax error'));

		const rejection = runMigrations(driver, 1);

		await expect(rejection).rejects.toThrow(DatabaseError);
		await expect(rejection).rejects.toThrow(/Migration to version 1 failed/);
	});

	it('propagates errors when reading initial PRAGMA user_version fails', async () => {
		const driver = makeMockSqliteDriver();
		const readError = new DatabaseError('cannot read pragma');
		driver.select.mockRejectedValueOnce(readError);

		await expect(runMigrations(driver, 1)).rejects.toBe(readError);
		expect(driver.transaction).not.toHaveBeenCalled();
	});
});
