import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { withTransaction } from '#lib/db';
import { AppError } from '#lib/error';

import { deleteTestDb, getRecord, openTestDb } from '../common';

const STORE_NAME = 'items';
const SECONDARY_STORE = 'logs';

let dbName: string;
let db: IDBDatabase;

describe('withTransaction', () => {
	beforeEach(async () => {
		dbName = `arcadia-tx-test-${crypto.randomUUID()}`;
		db = await openTestDb(dbName, [STORE_NAME, SECONDARY_STORE]);
	});

	afterEach(async () => {
		db.close();
		await deleteTestDb(dbName);
	});

	it('commits writes across stores and resolves with the callback result', async () => {
		const result = await withTransaction(db, [STORE_NAME, SECONDARY_STORE], 'readwrite', (tx) => {
			tx.objectStore(STORE_NAME).put({ id: '1', value: 'hello' });
			tx.objectStore(SECONDARY_STORE).put({ id: 'log-1', action: 'created' });
			return 'committed';
		});

		expect(result).toBe('committed');
		await expect(getRecord(db, STORE_NAME, '1')).resolves.toEqual({ id: '1', value: 'hello' });
		await expect(getRecord(db, SECONDARY_STORE, 'log-1')).resolves.toEqual({
			id: 'log-1',
			action: 'created'
		});
	});

	it('reads committed records in a readonly transaction', async () => {
		await withTransaction(db, STORE_NAME, 'readwrite', (tx) => {
			tx.objectStore(STORE_NAME).put({ id: '1', value: 'persisted' });
		});

		const record = await withTransaction(
			db,
			STORE_NAME,
			'readonly',
			(tx) =>
				new Promise((resolve, reject) => {
					const req = tx.objectStore(STORE_NAME).get('1');
					req.onsuccess = () => resolve(req.result);
					req.onerror = () => reject(req.error ?? new Error('Read failed'));
				})
		);

		expect(record).toEqual({ id: '1', value: 'persisted' });
	});

	it('rolls back queued writes and propagates AppError subclasses', async () => {
		class CustomError extends AppError {}

		await expect(
			withTransaction(db, STORE_NAME, 'readwrite', (tx) => {
				tx.objectStore(STORE_NAME).put({ id: '1', value: 'should-rollback' });
				throw new CustomError('custom error');
			})
		).rejects.toThrow(CustomError);

		await expect(getRecord(db, STORE_NAME, '1')).resolves.toBeUndefined();
	});

	it('rejects when the transaction is aborted explicitly', async () => {
		await expect(
			withTransaction(db, STORE_NAME, 'readwrite', (tx) => {
				tx.objectStore(STORE_NAME).put({ id: '1', value: 'aborted' });
				tx.abort();
			})
		).rejects.toThrow();
	});

	it('rejects when attempting a write inside a readonly transaction', async () => {
		await expect(
			withTransaction(db, STORE_NAME, 'readonly', (tx) => {
				tx.objectStore(STORE_NAME).put({ id: '1', value: 'disallowed' });
			})
		).rejects.toThrow();
	});
});
