import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { RefRepository } from '#lib/data';
import { DbStore, withTransaction, type Database } from '#lib/db';
import { AppError, DatabaseError, NotFoundError, ValidationError } from '#lib/error';
import { afterCursor, beforeCursor, type CommitId, type Page, type Ref } from '#lib/model';

import {
	createTestDb,
	DEFAULT_REF_NAME,
	DEFAULT_REPO_ID,
	makeCommitId,
	makeRef,
	makeRepoId,
	type TestDb
} from '../../common';

type RefPage = Page<Ref>;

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

			await expect(refs.create(ref)).resolves.toEqual(ref);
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
			await expect(
				db.get(DbStore.Refs, [invalid.repoId, invalid.name])
			).resolves.toBeUndefined();
		});

		it('throws DatabaseError when creating a ref with a duplicate ID', async () => {
			const ref = makeRef();
			await refs.create(ref);

			const rejection = refs.create(ref);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/Failed to create ref/);
		});

		it('throws DatabaseError when supplied a readonly transaction', async () => {
			const ref = makeRef();

			const rejection = withTransaction(db, DbStore.Refs, 'readonly', undefined, (tx) =>
				refs.create(ref, tx as unknown as Parameters<RefRepository['create']>[1])
			);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(
				/Supplied transaction must be opened in readwrite mode/
			);
			await expect(db.get(DbStore.Refs, [ref.repoId, ref.name])).resolves.toBeUndefined();
		});
	});

	describe('get', () => {
		it('returns the stored ref when it exists', async () => {
			const existing = makeRef();
			await db.add(DbStore.Refs, existing);

			await expect(refs.get(existing.repoId, existing.name)).resolves.toEqual(existing);
		});

		it('returns null when the ref does not exist', async () => {
			const missingId = DEFAULT_REPO_ID;
			const missingRefName = DEFAULT_REF_NAME;
			await expect(refs.get(missingId, missingRefName)).resolves.toBeNull();
		});

		it('reads uncommitted writes within a caller-supplied transaction', async () => {
			const ref = makeRef();

			const found = withTransaction(db, DbStore.Refs, 'readwrite', undefined, async (tx) => {
				await tx.objectStore(DbStore.Refs).add(ref);
				return refs.get(ref.repoId, ref.name, tx);
			});

			await expect(found).resolves.toEqual(ref);
		});

		it('throws DatabaseError when the stored record fails schema validation', async () => {
			const corrupt = makeRef({ commitId: '' as unknown as CommitId });
			await db.add(DbStore.Refs, corrupt);

			const rejection = refs.get(corrupt.repoId, corrupt.name);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/Corrupt ref record/);
		});

		it('throws DatabaseError when supplied a transaction without the refs store', async () => {
			const rejection = withTransaction(db, DbStore.Repos, 'readonly', undefined, (tx) =>
				refs.get(DEFAULT_REPO_ID, 'refName', tx)
			);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(
				/Supplied transaction does not contain required store/
			);
		});
	});

	describe('getPaginated', () => {
		it('returns first page of refs sorted by name with null cursors when total fits within limit', async () => {
			const repoId = DEFAULT_REPO_ID;
			const first = makeRef({ repoId, name: 'a' });
			const second = makeRef({ repoId, name: 'b' });
			const firstPage: RefPage = {
				entries: [first, second],
				beforeCursor: null,
				afterCursor: null
			};
			await Promise.all([first, second].map((r) => db.add(DbStore.Refs, r)));

			const cursor = undefined;
			const perPage = 2;
			await expect(refs.getPaginated(repoId, cursor, perPage)).resolves.toEqual(firstPage);
		});

		it('returns empty page with null cursors when no refs exist for the repo', async () => {
			const repoIdWithNoRefs = DEFAULT_REPO_ID;
			const emptyPage: RefPage = {
				entries: [],
				beforeCursor: null,
				afterCursor: null
			};

			await expect(refs.getPaginated(repoIdWithNoRefs)).resolves.toEqual(emptyPage);
		});

		it('only returns refs belonging to the requested repoId', async () => {
			const targetRepoId = DEFAULT_REPO_ID;
			const altRepoId = makeRepoId(2);
			const targetRef = makeRef({ repoId: targetRepoId, name: 'main' });
			const altRef = makeRef({ repoId: altRepoId, name: 'main' });
			const expected: RefPage = {
				entries: [targetRef],
				beforeCursor: null,
				afterCursor: null
			};
			await Promise.all([targetRef, altRef].map((r) => db.add(DbStore.Refs, r)));

			await expect(refs.getPaginated(targetRepoId)).resolves.toEqual(expected);
		});

		it('returns afterCursor when more refs exist beyond the limit', async () => {
			const repoId = DEFAULT_REPO_ID;
			const first = makeRef({ repoId, name: 'a' });
			const second = makeRef({ repoId, name: 'b' });
			const firstPage: RefPage = {
				entries: [first],
				beforeCursor: null,
				afterCursor: afterCursor(first.name)
			};
			await Promise.all([first, second].map((r) => db.add(DbStore.Refs, r)));

			const cursor = undefined;
			const perPage = 1;
			await expect(refs.getPaginated(repoId, cursor, perPage)).resolves.toEqual(firstPage);
		});

		it('returns next page with beforeCursor when afterCursor is supplied', async () => {
			const repoId = DEFAULT_REPO_ID;
			const first = makeRef({ repoId, name: 'a' });
			const second = makeRef({ repoId, name: 'b' });
			const secondPage: RefPage = {
				entries: [second],
				beforeCursor: beforeCursor(second.name),
				afterCursor: null
			};
			await Promise.all([first, second].map((r) => db.add(DbStore.Refs, r)));

			const cursor = afterCursor(first.name);
			const perPage = 1;
			await expect(refs.getPaginated(repoId, cursor, perPage)).resolves.toEqual(secondPage);
		});

		it('returns previous page in ascending order when beforeCursor is supplied', async () => {
			const repoId = DEFAULT_REPO_ID;
			const first = makeRef({ repoId, name: 'a' });
			const second = makeRef({ repoId, name: 'b' });
			const third = makeRef({ repoId, name: 'c' });
			const fourth = makeRef({ repoId, name: 'd' });
			const previousPage: RefPage = {
				entries: [second, third],
				beforeCursor: beforeCursor(second.name),
				afterCursor: afterCursor(third.name)
			};
			await Promise.all([first, second, third, fourth].map((r) => db.add(DbStore.Refs, r)));

			const cursor = beforeCursor(fourth.name);
			const perPage = 2;
			await expect(refs.getPaginated(repoId, cursor, perPage)).resolves.toEqual(previousPage);
		});

		it('returns null beforeCursor when beforeCursor reaches the start of the list', async () => {
			const repoId = DEFAULT_REPO_ID;
			const first = makeRef({ repoId, name: 'a' });
			const second = makeRef({ repoId, name: 'b' });
			const previousPage: RefPage = {
				entries: [first],
				beforeCursor: null,
				afterCursor: afterCursor(first.name)
			};
			await Promise.all([first, second].map((r) => db.add(DbStore.Refs, r)));

			const cursor = beforeCursor(second.name);
			const perPage = 1;
			await expect(refs.getPaginated(repoId, cursor, perPage)).resolves.toEqual(previousPage);
		});

		it('reads uncommitted writes within a caller-supplied transaction', async () => {
			const repoId = DEFAULT_REPO_ID;
			const existing = makeRef({ repoId, name: 'a' });
			const created = makeRef({ repoId, name: 'b' });
			const expected: RefPage = {
				entries: [existing, created],
				beforeCursor: null,
				afterCursor: null
			};
			await db.add(DbStore.Refs, existing);

			const found = withTransaction(db, DbStore.Refs, 'readwrite', undefined, async (tx) => {
				await tx.objectStore(DbStore.Refs).add(created);
				return await refs.getPaginated(repoId, undefined, 2, tx);
			});

			await expect(found).resolves.toEqual(expected);
		});

		it.each([0, -1, 1.5, NaN, Infinity, 101])(
			'throws ValidationError when limit is %s',
			async (limit) => {
				await expect(refs.getPaginated(DEFAULT_REPO_ID, undefined, limit)).rejects.toThrow(
					ValidationError
				);
			}
		);

		it('throws DatabaseError when a stored record fails schema validation', async () => {
			const repoId = DEFAULT_REPO_ID;
			const corrupt = makeRef({ repoId, commitId: '' as unknown as CommitId });
			await db.add(DbStore.Refs, corrupt);

			const rejection = refs.getPaginated(repoId);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/Corrupt ref record in/);
		});

		it('throws DatabaseError when supplied a transaction without the refs store', async () => {
			const rejection = withTransaction(db, DbStore.Repos, 'readonly', undefined, (tx) =>
				refs.getPaginated(DEFAULT_REPO_ID, undefined, 1, tx)
			);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(
				/Supplied transaction does not contain required store/
			);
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
			await expect(db.get(DbStore.Refs, [initial.repoId, initial.name])).resolves.toEqual(
				expected
			);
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
			await expect(db.get(DbStore.Refs, [initial.repoId, initial.name])).resolves.toEqual(
				initial
			);
		});

		it('throws ValidationError for invalid ref input', async () => {
			const initial = makeRef();
			const invalidCommitId = '' as unknown as CommitId;
			await db.add(DbStore.Refs, initial);

			await expect(
				refs.update(initial.repoId, initial.name, invalidCommitId)
			).rejects.toThrow(ValidationError);
			await expect(db.get(DbStore.Refs, [initial.repoId, initial.name])).resolves.toEqual(
				initial
			);
		});

		it('throws NotFoundError when updating a ref that does not exist', async () => {
			const missingRepoId = DEFAULT_REPO_ID;
			const missingRefName = DEFAULT_REF_NAME;
			const newCommitId = makeCommitId(1);

			await expect(refs.update(missingRepoId, missingRefName, newCommitId)).rejects.toThrow(
				NotFoundError
			);
			await expect(
				db.get(DbStore.Refs, [missingRepoId, missingRefName])
			).resolves.toBeUndefined();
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
			const existing = makeRef();
			await db.add(DbStore.Refs, existing);

			await refs.delete(existing.repoId, existing.name);

			await expect(
				db.get(DbStore.Refs, [existing.repoId, existing.name])
			).resolves.toBeUndefined();
		});

		it('succeeds idempotently when the ref does not exist', async () => {
			const repoId = DEFAULT_REPO_ID;
			const missingRefName = DEFAULT_REF_NAME;
			await expect(refs.delete(repoId, missingRefName)).resolves.toBeUndefined();
		});

		it('participates in a caller-supplied readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const existing = makeRef();
			await db.add(DbStore.Refs, existing);

			await expect(
				withTransaction(db, DbStore.Refs, 'readwrite', undefined, async (tx) => {
					await refs.delete(existing.repoId, existing.name, tx);
					throw new AbortError('rollback');
				})
			).rejects.toThrow(AbortError);
			await expect(db.get(DbStore.Refs, [existing.repoId, existing.name])).resolves.toEqual(
				existing
			);
		});

		it('throws DatabaseError when supplied a readonly transaction', async () => {
			const existing = makeRef();
			await db.add(DbStore.Refs, existing);

			await expect(
				withTransaction(db, DbStore.Refs, 'readonly', undefined, (tx) =>
					refs.delete(
						existing.repoId,
						existing.name,
						tx as unknown as Parameters<RefRepository['delete']>[2]
					)
				)
			).rejects.toThrow(DatabaseError);
			await expect(db.get(DbStore.Refs, [existing.repoId, existing.name])).resolves.toEqual(
				existing
			);
		});
	});
});
