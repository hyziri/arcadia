import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { RefRepository } from '#lib/data';
import { DbStore, withTransaction, type Database } from '#lib/db';
import { AppError, DatabaseError, NotFoundError, ValidationError } from '#lib/error';
import type { CommitId } from '#lib/model';

import {
	createTestDb,
	DEFAULT_REF_NAME,
	DEFAULT_REPO_ID,
	makeCommitId,
	makeRef,
	type TestDb
} from '../../common';

let testDb: TestDb;
let db: Database;
let refs: RefRepository;

describe('RefRepository', () => {
	beforeEach(async () => {
		testDb = await createTestDb('arcadia-ref-test');
		db = testDb.db;
		refs = new RefRepository(db);
	});

	afterEach(async () => {
		await testDb.cleanup();
	});

	describe('create', () => {
		it('persists and returns a valid ref record', async () => {
			const ref = makeRef();

			const created = await refs.create(ref);
			expect(created).toEqual(ref);
			await expect(db.get(DbStore.Refs, [ref.repoId, ref.name])).resolves.toEqual(ref);
		});

		it('participates in a caller-supplied readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const ref = makeRef();

			await expect(
				withTransaction(db, DbStore.Refs, 'readwrite', undefined, async (tx) => {
					await refs.create(ref, tx);
					throw new AbortError('rollback');
				})
			).rejects.toThrow(AbortError);

			await expect(db.get(DbStore.Refs, [ref.repoId, ref.name])).resolves.toBeUndefined();
		});

		it('throws ValidationError for invalid ref input without writing', async () => {
			const invalid = makeRef({ commitId: '' as unknown as CommitId });

			await expect(refs.create(invalid)).rejects.toThrow(ValidationError);
			await expect(db.get(DbStore.Refs, [invalid.repoId, invalid.name])).resolves.toBeUndefined();
		});

		it('throws DatabaseError when creating a ref with a duplicate ID', async () => {
			const ref = makeRef();
			await refs.create(ref);

			await expect(refs.create(ref)).rejects.toThrow(DatabaseError);
		});

		it('throws DatabaseError when supplied a readonly transaction', async () => {
			const ref = makeRef();

			await expect(
				withTransaction(db, DbStore.Refs, 'readonly', undefined, (tx) =>
					refs.create(ref, tx as unknown as Parameters<RefRepository['create']>[1])
				)
			).rejects.toThrow(DatabaseError);
		});
	});

	describe('get', () => {
		it('returns the stored ref when it exists', async () => {
			const ref = makeRef();
			await db.add(DbStore.Refs, ref);

			await expect(refs.get(ref.repoId, ref.name)).resolves.toEqual(ref);
		});

		it('returns null when the ref does not exist', async () => {
			await expect(refs.get(DEFAULT_REPO_ID, 'refName')).resolves.toBeNull();
		});

		it('reads uncommitted writes within a caller-supplied transaction', async () => {
			const ref = makeRef();

			const found = await withTransaction(db, DbStore.Refs, 'readwrite', undefined, async (tx) => {
				await refs.create(ref, tx);
				return refs.get(ref.repoId, ref.name, tx);
			});

			expect(found).toEqual(ref);
		});

		it('throws DatabaseError when the stored record fails schema validation', async () => {
			const invalid = makeRef({ commitId: '' as unknown as CommitId });
			await db.put(DbStore.Refs, invalid);

			await expect(refs.get(invalid.repoId, invalid.name)).rejects.toThrow(DatabaseError);
		});

		it('throws DatabaseError when supplied a transaction without the refs store', async () => {
			await expect(
				withTransaction(db, DbStore.Repos, 'readonly', undefined, (tx) =>
					refs.get(DEFAULT_REPO_ID, 'refName', tx)
				)
			).rejects.toThrow(DatabaseError);
		});
	});

	describe('update', () => {
		it('updates an existing ref and returns the updated record', async () => {
			const initial = makeRef();
			const newCommitId = makeCommitId(1);
			const expected = { ...initial, commitId: newCommitId };
			await db.add(DbStore.Refs, initial);

			const result = refs.update(initial.repoId, initial.name, newCommitId);

			await expect(result).resolves.toEqual(expected);
			await expect(db.get(DbStore.Refs, [initial.repoId, initial.name])).resolves.toEqual(expected);
		});

		it('participates in a caller-supplied readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const initial = makeRef();
			const newCommitId = makeCommitId(1);
			await db.add(DbStore.Refs, initial);

			await expect(
				withTransaction(db, DbStore.Refs, 'readwrite', undefined, async (tx) => {
					await refs.update(initial.repoId, initial.name, newCommitId, tx);
					throw new AbortError('rollback');
				})
			).rejects.toThrow(AbortError);
			await expect(db.get(DbStore.Refs, [initial.repoId, initial.name])).resolves.toEqual(initial);
		});

		it('throws ValidationError for invalid ref input', async () => {
			const initial = makeRef();
			const invalidCommitId = '' as unknown as CommitId;
			await db.add(DbStore.Refs, initial);

			await expect(refs.update(initial.repoId, initial.name, invalidCommitId)).rejects.toThrow(
				ValidationError
			);
			await expect(db.get(DbStore.Refs, [initial.repoId, initial.name])).resolves.toEqual(initial);
		});

		it('throws NotFoundError when updating a ref that does not exist', async () => {
			const missingRepoId = DEFAULT_REPO_ID;
			const missingRefName = DEFAULT_REF_NAME;
			const newCommitId = makeCommitId(1);

			await expect(refs.update(missingRepoId, missingRefName, newCommitId)).rejects.toThrow(
				NotFoundError
			);
			await expect(db.get(DbStore.Refs, [missingRepoId, missingRefName])).resolves.toBeUndefined();
		});

		it('throws DatabaseError when supplied a readonly transaction', async () => {
			const existing = makeRef();
			const newCommitId = makeCommitId(1);
			await db.add(DbStore.Refs, existing);

			await expect(
				withTransaction(db, DbStore.Refs, 'readonly', undefined, (tx) =>
					refs.update(
						existing.repoId,
						existing.name,
						newCommitId,
						tx as unknown as Parameters<RefRepository['update']>[3]
					)
				)
			).rejects.toThrow(DatabaseError);
			await expect(db.get(DbStore.Refs, [existing.repoId, existing.name])).resolves.toEqual(
				existing
			);
		});
	});

	describe('delete', () => {
		it('removes an existing ref record', async () => {
			const ref = makeRef();
			await refs.create(ref);

			await refs.delete(ref.repoId, ref.name);

			await expect(db.get(DbStore.Refs, [ref.repoId, ref.name])).resolves.toBeUndefined();
		});

		it('succeeds idempotently when the ref does not exist', async () => {
			await expect(refs.delete(DEFAULT_REPO_ID, 'refName')).resolves.toBeUndefined();
		});

		it('participates in a caller-supplied readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const ref = makeRef();
			await refs.create(ref);

			await expect(
				withTransaction(db, DbStore.Refs, 'readwrite', undefined, async (tx) => {
					await refs.delete(ref.repoId, ref.name, tx);
					throw new AbortError('rollback');
				})
			).rejects.toThrow(AbortError);

			await expect(db.get(DbStore.Refs, [ref.repoId, ref.name])).resolves.toEqual(ref);
		});

		it('throws DatabaseError when supplied a readonly transaction', async () => {
			const ref = makeRef();
			await refs.create(ref);

			await expect(
				withTransaction(db, DbStore.Refs, 'readonly', undefined, (tx) =>
					refs.delete(ref.repoId, ref.name, tx as unknown as Parameters<RefRepository['delete']>[2])
				)
			).rejects.toThrow(DatabaseError);
			await expect(db.get(DbStore.Refs, [ref.repoId, ref.name])).resolves.toEqual(ref);
		});
	});
});
