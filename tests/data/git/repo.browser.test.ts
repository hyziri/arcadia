import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { RepoRepository } from '#lib/data';
import { DbStore, withTransaction, type Database } from '#lib/db';
import { AppError, DatabaseError, NotFoundError, ValidationError } from '#lib/error';

import { createTestDb, DEFAULT_REPO_ID, makeRepo, type TestDb } from '../../common';

let testDb: TestDb;
let db: Database;
let repos: RepoRepository;

describe('RepoRepository', () => {
	beforeEach(async () => {
		testDb = await createTestDb('arcadia-repo-test');
		db = testDb.db;
		repos = new RepoRepository(db);
	});

	afterEach(async () => {
		await testDb.cleanup();
	});

	describe('create', () => {
		it('persists and returns a valid repo record', async () => {
			const repo = makeRepo();

			const created = await repos.create(repo);

			expect(created).toEqual(repo);
			await expect(db.get(DbStore.Repos, repo.id)).resolves.toEqual(repo);
		});

		it('participates in a caller-supplied readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const repo = makeRepo();

			await expect(
				withTransaction(db, DbStore.Repos, 'readwrite', undefined, async (tx) => {
					await repos.create(repo, tx);
					throw new AbortError('rollback');
				})
			).rejects.toThrow(AbortError);

			await expect(db.get(DbStore.Repos, repo.id)).resolves.toBeUndefined();
		});

		it('throws ValidationError for invalid repo input without writing', async () => {
			const invalid = makeRepo({ headRef: '' });

			await expect(repos.create(invalid)).rejects.toThrow(ValidationError);
			await expect(db.get(DbStore.Repos, invalid.id)).resolves.toBeUndefined();
		});

		it('throws DatabaseError when creating a repo with a duplicate ID', async () => {
			const repo = makeRepo();
			await repos.create(repo);

			await expect(repos.create(repo)).rejects.toThrow(DatabaseError);
		});

		it('throws DatabaseError when supplied a readonly transaction', async () => {
			const repo = makeRepo();

			await expect(
				withTransaction(db, DbStore.Repos, 'readonly', undefined, (tx) =>
					repos.create(repo, tx as unknown as Parameters<RepoRepository['create']>[1])
				)
			).rejects.toThrow(DatabaseError);
		});
	});

	describe('get', () => {
		it('returns the stored repo when it exists', async () => {
			const repo = makeRepo();
			await db.put(DbStore.Repos, repo);

			await expect(repos.get(repo.id)).resolves.toEqual(repo);
		});

		it('returns null when the repo does not exist', async () => {
			await expect(repos.get(DEFAULT_REPO_ID)).resolves.toBeNull();
		});

		it('reads uncommitted writes within a caller-supplied transaction', async () => {
			const repo = makeRepo();

			const found = await withTransaction(db, DbStore.Repos, 'readwrite', undefined, async (tx) => {
				await repos.create(repo, tx);
				return repos.get(repo.id, tx);
			});

			expect(found).toEqual(repo);
		});

		it('throws DatabaseError when the stored record fails schema validation', async () => {
			const id = DEFAULT_REPO_ID;
			await db.put(DbStore.Repos, { id, headRef: '', createdAt: -1, updatedAt: 0 });

			await expect(repos.get(id)).rejects.toThrow(DatabaseError);
		});

		it('throws DatabaseError when supplied a transaction without the repos store', async () => {
			await expect(
				withTransaction(db, DbStore.Refs, 'readonly', undefined, (tx) =>
					repos.get(DEFAULT_REPO_ID, tx)
				)
			).rejects.toThrow(DatabaseError);
		});
	});

	describe('update', () => {
		it('updates an existing repo and returns the updated record', async () => {
			const initial = makeRepo();
			await repos.create(initial);
			const updated = makeRepo({ headRef: 'draft', updatedAt: 2000 });

			const result = await repos.update(updated);

			expect(result).toEqual(updated);
			await expect(db.get(DbStore.Repos, updated.id)).resolves.toEqual(updated);
		});

		it('participates in a caller-supplied readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const initial = makeRepo();
			await repos.create(initial);
			const updated = makeRepo({ headRef: 'draft', updatedAt: 2000 });

			await expect(
				withTransaction(db, DbStore.Repos, 'readwrite', undefined, async (tx) => {
					await repos.update(updated, tx);
					throw new AbortError('rollback');
				})
			).rejects.toThrow(AbortError);

			await expect(db.get(DbStore.Repos, initial.id)).resolves.toEqual(initial);
		});

		it('throws ValidationError for invalid repo input', async () => {
			const initial = makeRepo();
			await repos.create(initial);
			const invalid = makeRepo({ headRef: '' });

			await expect(repos.update(invalid)).rejects.toThrow(ValidationError);
			await expect(db.get(DbStore.Repos, initial.id)).resolves.toEqual(initial);
		});

		it('throws NotFoundError when updating a repo that does not exist', async () => {
			const missing = makeRepo({ id: DEFAULT_REPO_ID });

			await expect(repos.update(missing)).rejects.toThrow(NotFoundError);
			await expect(db.get(DbStore.Repos, missing.id)).resolves.toBeUndefined();
		});

		it('throws DatabaseError when supplied a readonly transaction', async () => {
			const repo = makeRepo();
			await repos.create(repo);

			await expect(
				withTransaction(db, DbStore.Repos, 'readonly', undefined, (tx) =>
					repos.update(
						makeRepo({ headRef: 'draft' }),
						tx as unknown as Parameters<RepoRepository['update']>[1]
					)
				)
			).rejects.toThrow(DatabaseError);
		});
	});

	describe('delete', () => {
		it('removes an existing repo record', async () => {
			const repo = makeRepo();
			await repos.create(repo);

			await repos.delete(repo.id);

			await expect(db.get(DbStore.Repos, repo.id)).resolves.toBeUndefined();
		});

		it('succeeds idempotently when the repo does not exist', async () => {
			await expect(repos.delete(DEFAULT_REPO_ID)).resolves.toBeUndefined();
		});

		it('participates in a caller-supplied readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const repo = makeRepo();
			await repos.create(repo);

			await expect(
				withTransaction(db, DbStore.Repos, 'readwrite', undefined, async (tx) => {
					await repos.delete(repo.id, tx);
					throw new AbortError('rollback');
				})
			).rejects.toThrow(AbortError);

			await expect(db.get(DbStore.Repos, repo.id)).resolves.toEqual(repo);
		});

		it('throws DatabaseError when supplied a readonly transaction', async () => {
			const repo = makeRepo();
			await repos.create(repo);

			await expect(
				withTransaction(db, DbStore.Repos, 'readonly', undefined, (tx) =>
					repos.delete(repo.id, tx as unknown as Parameters<RepoRepository['delete']>[1])
				)
			).rejects.toThrow(DatabaseError);
			await expect(db.get(DbStore.Repos, repo.id)).resolves.toEqual(repo);
		});
	});
});
