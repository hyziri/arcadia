import { openDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
	DbStore,
	withTransaction,
	wrapDatabaseError,
	type ArcadiaDbSchema,
	type Database
} from '#lib/db';
import { AppError, DatabaseError } from '#lib/error';
import { type Repo } from '#lib/model';

import { DEFAULT_REPO_ID, deleteTestDb, makeRef, makeRepo } from '../common';

let dbName: string;
let db: Database;

describe('withTransaction', () => {
	beforeEach(async () => {
		dbName = `arcadia-tx-test-${crypto.randomUUID()}`;
		db = await openDB<ArcadiaDbSchema>(dbName, 1, {
			upgrade(database) {
				database.createObjectStore(DbStore.Repos, { keyPath: 'id' });
				database.createObjectStore(DbStore.Refs, { keyPath: ['repoId', 'name'] });
			}
		});
	});

	afterEach(async () => {
		db.close();
		await deleteTestDb(dbName);
	});

	it('commits writes across stores and resolves with the callback result', async () => {
		const repo = makeRepo();
		const ref = makeRef();

		const result = await withTransaction(
			db,
			[DbStore.Repos, DbStore.Refs],
			'readwrite',
			undefined,
			async (tx) => {
				await tx.objectStore(DbStore.Repos).add(repo);
				await tx.objectStore(DbStore.Refs).add(ref);
				return 'committed';
			}
		);

		expect(result).toBe('committed');
		await expect(db.get(DbStore.Repos, repo.id)).resolves.toEqual(repo);
		await expect(db.get(DbStore.Refs, [ref.repoId, ref.name])).resolves.toEqual(ref);
	});

	it('reads committed records in a readonly transaction', async () => {
		const repo = makeRepo();
		await db.add(DbStore.Repos, repo);

		const record = await withTransaction(db, DbStore.Repos, 'readonly', undefined, (tx) =>
			tx.objectStore(DbStore.Repos).get(repo.id)
		);

		expect(record).toEqual(repo);
	});

	it('rolls back queued writes and propagates AppError subclasses', async () => {
		class CustomError extends AppError {}
		const repo = makeRepo();

		await expect(
			withTransaction(db, DbStore.Repos, 'readwrite', undefined, async (tx) => {
				await tx.objectStore(DbStore.Repos).add(repo);
				throw new CustomError('custom error');
			})
		).rejects.toThrow(CustomError);

		await expect(db.get(DbStore.Repos, repo.id)).resolves.toBeUndefined();
	});

	it('rejects when the transaction is aborted explicitly', async () => {
		const repo = makeRepo();

		await expect(
			withTransaction(db, DbStore.Repos, 'readwrite', undefined, (tx) => {
				void tx
					.objectStore(DbStore.Repos)
					.add(repo)
					.catch(() => {});
				tx.abort();
			})
		).rejects.toThrow(DatabaseError);
		await expect(db.get(DbStore.Repos, repo.id)).resolves.toBeUndefined();
	});

	it('rejects when attempting a write inside a readonly transaction', async () => {
		const repo = makeRepo();

		await expect(
			withTransaction(db, DbStore.Repos, 'readonly', undefined, (tx) => {
				const store = tx.objectStore(DbStore.Repos) as unknown as {
					add(value: Repo): Promise<unknown>;
				};
				return store.add(repo);
			})
		).rejects.toThrow(DatabaseError);
		await expect(db.get(DbStore.Repos, repo.id)).resolves.toBeUndefined();
	});

	it('reuses a caller-supplied transaction and participates in its rollback', async () => {
		class CustomError extends AppError {}
		const repo = makeRepo();

		await expect(
			withTransaction(
				db,
				[DbStore.Repos, DbStore.Refs],
				'readwrite',
				undefined,
				async (outerTx) => {
					await withTransaction(db, DbStore.Repos, 'readwrite', outerTx, (innerTx) =>
						innerTx.objectStore(DbStore.Repos).put(repo)
					);

					await withTransaction(db, DbStore.Refs, 'readwrite', outerTx, () => {
						throw new CustomError('abort outer');
					});
				}
			)
		).rejects.toThrow(CustomError);

		await expect(db.get(DbStore.Repos, repo.id)).resolves.toBeUndefined();
	});

	it('allows readonly work inside a caller-supplied readwrite transaction', async () => {
		const repo = makeRepo();
		await db.add(DbStore.Repos, repo);

		const record = await withTransaction(db, DbStore.Repos, 'readwrite', undefined, (outerTx) =>
			withTransaction(db, DbStore.Repos, 'readonly', outerTx, (tx) =>
				tx.objectStore(DbStore.Repos).get(repo.id)
			)
		);

		expect(record).toEqual(repo);
	});

	it('rejects with DatabaseError when readwrite work receives a readonly transaction', async () => {
		const repo = makeRepo();

		await expect(
			withTransaction(db, DbStore.Repos, 'readonly', undefined, (readonlyTx) =>
				withTransaction(db, DbStore.Repos, 'readwrite', readonlyTx, (tx) =>
					tx.objectStore(DbStore.Repos).add(repo)
				)
			)
		).rejects.toThrow(DatabaseError);
		await expect(db.get(DbStore.Repos, repo.id)).resolves.toBeUndefined();
	});

	it('rejects with DatabaseError when supplied transaction omits a required store', async () => {
		await expect(
			withTransaction(db, DbStore.Repos, 'readonly', undefined, (reposOnlyTx) =>
				withTransaction(db, DbStore.Refs, 'readonly', reposOnlyTx, (tx) =>
					tx.objectStore(DbStore.Refs).get([DEFAULT_REPO_ID, 'main'])
				)
			)
		).rejects.toThrow(DatabaseError);
	});
});

describe('wrapDatabaseError', () => {
	it('resolves with the underlying value on success', async () => {
		await expect(wrapDatabaseError(Promise.resolve('ok'), 'should not fail')).resolves.toBe(
			'ok'
		);
	});

	it('wraps non-AppError rejections in DatabaseError with message and cause', async () => {
		const cause = new DOMException('Duplicate key', 'ConstraintError');

		const promise = wrapDatabaseError(Promise.reject(cause), 'Failed to create repo');

		await expect(promise).rejects.toThrow(DatabaseError);
		await expect(promise).rejects.toMatchObject({
			message: 'Failed to create repo',
			cause
		});
	});

	it('rethrows existing AppError subclasses without wrapping', async () => {
		class CustomError extends AppError {}
		const existing = new CustomError('already typed');

		await expect(
			wrapDatabaseError(Promise.reject(existing), 'should not wrap')
		).rejects.toThrow(CustomError);
	});
});
