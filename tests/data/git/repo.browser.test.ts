import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { RepoRepository } from '#lib/data';
import { DbStore, withTransaction, type Database } from '#lib/db';
import { AppError, DatabaseError, NotFoundError, ValidationError } from '#lib/error';

import { createTestDb, DEFAULT_REPO_ID, makeRepo, makeRepoId, type TestDb } from '../../common';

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

			await expect(repos.create(repo)).resolves.toEqual(repo);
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
			const existing = makeRepo();
			await db.add(DbStore.Repos, existing);

			const rejection = repos.create(existing);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/Failed to create repo/);
		});

		it('throws DatabaseError when supplied a readonly transaction', async () => {
			const repo = makeRepo();

			const rejection = withTransaction(db, DbStore.Repos, 'readonly', undefined, (tx) =>
				repos.create(repo, tx as unknown as Parameters<RepoRepository['create']>[1])
			);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(
				/Supplied transaction must be opened in readwrite mode/
			);
			await expect(db.get(DbStore.Repos, repo.id)).resolves.toBeUndefined();
		});
	});

	describe('get', () => {
		it('returns the stored repo when it exists', async () => {
			const existing = makeRepo();
			await db.add(DbStore.Repos, existing);

			await expect(repos.get(existing.id)).resolves.toEqual(existing);
		});

		it('returns null when the repo does not exist', async () => {
			const missingId = DEFAULT_REPO_ID;
			await expect(repos.get(missingId)).resolves.toBeNull();
		});

		it('reads uncommitted writes within a caller-supplied transaction', async () => {
			const repo = makeRepo();

			const found = withTransaction(db, DbStore.Repos, 'readwrite', undefined, async (tx) => {
				await tx.objectStore(DbStore.Repos).add(repo);
				return repos.get(repo.id, tx);
			});

			await expect(found).resolves.toEqual(repo);
		});

		it('throws DatabaseError when the stored record fails schema validation', async () => {
			const corrupt = makeRepo({ headRef: '', createdAt: -1, updatedAt: 0 });
			await db.add(DbStore.Repos, corrupt);

			const rejection = repos.get(corrupt.id);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/Corrupt repo record/);
		});

		it('throws DatabaseError when supplied a transaction without the repos store', async () => {
			const rejection = withTransaction(db, DbStore.Refs, 'readonly', undefined, (tx) =>
				repos.get(DEFAULT_REPO_ID, tx)
			);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(
				/Supplied transaction does not contain required store/
			);
		});
	});

	describe('getMany', () => {
		it('returns stored repos when they exist', async () => {
			const first = makeRepo({ id: makeRepoId(1) });
			const second = makeRepo({ id: makeRepoId(2) });
			await Promise.all([first, second].map((r) => db.add(DbStore.Repos, r)));

			await expect(repos.getMany([first.id, second.id])).resolves.toEqual(
				new Map([
					[first.id, first],
					[second.id, second]
				])
			);
		});

		it('deduplicates requested IDs and omits missing repos', async () => {
			const existing = makeRepo({ id: makeRepoId(1) });
			const missingId = makeRepoId(2);
			await db.add(DbStore.Repos, existing);

			await expect(repos.getMany([existing.id, existing.id, missingId])).resolves.toEqual(
				new Map([[existing.id, existing]])
			);
		});

		it('returns empty map when no ids are provided', async () => {
			const existing = makeRepo();
			await db.add(DbStore.Repos, existing);

			await expect(repos.getMany([])).resolves.toEqual(new Map());
		});

		it('returns empty map when no stored repos were found', async () => {
			const existing = makeRepo({ id: makeRepoId(1) });
			const missingId = makeRepoId(2);
			await db.add(DbStore.Repos, existing);

			await expect(repos.getMany([missingId])).resolves.toEqual(new Map());
		});

		it('reads uncommitted writes within a caller-owned transaction', async () => {
			const existing = makeRepo({ id: makeRepoId(1) });
			const uncommitted = makeRepo({ id: makeRepoId(2) });
			await db.add(DbStore.Repos, existing);

			const found = withTransaction(db, DbStore.Repos, 'readwrite', undefined, async (tx) => {
				await tx.objectStore(DbStore.Repos).add(uncommitted);
				return repos.getMany([existing.id, uncommitted.id], tx);
			});

			await expect(found).resolves.toEqual(
				new Map([
					[existing.id, existing],
					[uncommitted.id, uncommitted]
				])
			);
		});

		it('throws ValidationError when batch exceeds max batch size', async () => {
			const ids = Array.from({ length: 101 }, (_, i) => makeRepoId(i));

			await expect(repos.getMany(ids)).rejects.toThrow(ValidationError);
		});

		it('throws DatabaseError when a stored record fails schema validation', async () => {
			const corrupt = makeRepo({ headRef: '', createdAt: -1, updatedAt: 0 });
			await db.add(DbStore.Repos, corrupt);

			const rejection = repos.getMany([corrupt.id]);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/Corrupt repo record/);
		});

		it('throws DatabaseError when supplied a transaction without the repos store', async () => {
			const rejection = withTransaction(db, DbStore.Refs, 'readonly', undefined, (tx) =>
				// getMany still validates a supplied transaction even when ids is empty
				repos.getMany([], tx)
			);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(
				/Supplied transaction does not contain required store/
			);
		});
	});

	describe('update', () => {
		it('updates an existing repo and returns the updated record', async () => {
			const initial = makeRepo();
			const patch = { headRef: 'draft', updatedAt: 2000 };
			const expected = { ...initial, ...patch };
			await db.add(DbStore.Repos, initial);

			const result = repos.update(initial.id, patch);

			await expect(result).resolves.toEqual(expected);
			await expect(db.get(DbStore.Repos, expected.id)).resolves.toEqual(expected);
		});

		it('participates in a caller-supplied readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const initial = makeRepo();
			const patch = { headRef: 'draft', updatedAt: 2000 };
			await db.add(DbStore.Repos, initial);

			await expect(
				withTransaction(db, DbStore.Repos, 'readwrite', undefined, async (tx) => {
					await repos.update(initial.id, patch, tx);
					throw new AbortError('rollback');
				})
			).rejects.toThrow(AbortError);
			await expect(db.get(DbStore.Repos, initial.id)).resolves.toEqual(initial);
		});

		it('throws ValidationError for invalid patch values', async () => {
			const initial = makeRepo();
			const invalid = { headRef: '' };
			await db.add(DbStore.Repos, initial);

			const rejection = repos.update(initial.id, invalid);

			await expect(rejection).rejects.toThrow(ValidationError);
			await expect(rejection).rejects.toThrow(/Invalid repo record/);
			await expect(db.get(DbStore.Repos, initial.id)).resolves.toEqual(initial);
		});

		it('throws ValidationError for empty patch', async () => {
			const initial = makeRepo();
			const empty = {};
			await db.add(DbStore.Repos, initial);

			const rejection = repos.update(initial.id, empty);

			await expect(rejection).rejects.toThrow(ValidationError);
			await expect(rejection).rejects.toThrow(/Update patch.*cannot be empty/);
			await expect(db.get(DbStore.Repos, initial.id)).resolves.toEqual(initial);
		});

		it('throws NotFoundError when updating a repo that does not exist', async () => {
			const missingId = DEFAULT_REPO_ID;
			const patch = { headRef: 'draft', updatedAt: 2000 };

			await expect(repos.update(missingId, patch)).rejects.toThrow(NotFoundError);
			await expect(db.get(DbStore.Repos, missingId)).resolves.toBeUndefined();
		});

		it('throws DatabaseError when supplied a readonly transaction', async () => {
			const existing = makeRepo();
			const patch = { headRef: 'draft', updatedAt: 2000 };
			await db.add(DbStore.Repos, existing);

			await expect(
				withTransaction(db, DbStore.Repos, 'readonly', undefined, (tx) =>
					repos.update(
						existing.id,
						patch,
						tx as unknown as Parameters<RepoRepository['update']>[2]
					)
				)
			).rejects.toThrow(DatabaseError);
			await expect(db.get(DbStore.Repos, existing.id)).resolves.toEqual(existing);
		});
	});

	describe('delete', () => {
		it('removes an existing repo record', async () => {
			const existing = makeRepo();
			await db.add(DbStore.Repos, existing);

			await repos.delete(existing.id);

			await expect(db.get(DbStore.Repos, existing.id)).resolves.toBeUndefined();
		});

		it('succeeds idempotently when the repo does not exist', async () => {
			const missingId = DEFAULT_REPO_ID;
			await expect(repos.delete(missingId)).resolves.toBeUndefined();
		});

		it('participates in a caller-supplied readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const existing = makeRepo();
			await db.add(DbStore.Repos, existing);

			await expect(
				withTransaction(db, DbStore.Repos, 'readwrite', undefined, async (tx) => {
					await repos.delete(existing.id, tx);
					throw new AbortError('rollback');
				})
			).rejects.toThrow(AbortError);
			await expect(db.get(DbStore.Repos, existing.id)).resolves.toEqual(existing);
		});

		it('throws DatabaseError when supplied a readonly transaction', async () => {
			const existing = makeRepo();
			await db.add(DbStore.Repos, existing);

			await expect(
				withTransaction(db, DbStore.Repos, 'readonly', undefined, (tx) =>
					repos.delete(
						existing.id,
						tx as unknown as Parameters<RepoRepository['delete']>[1]
					)
				)
			).rejects.toThrow(DatabaseError);
			await expect(db.get(DbStore.Repos, existing.id)).resolves.toEqual(existing);
		});
	});
});
