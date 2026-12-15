import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CommitRepository } from '#lib/data';
import { DbStore, withTransaction, type Database } from '#lib/db';
import { AppError, DatabaseError, NotFoundError, ValidationError } from '#lib/error';
import type { ObjectId } from '#lib/model';

import {
	createTestDb,
	DEFAULT_COMMIT_ID,
	makeCommit,
	makeCommitId,
	type TestDb
} from '../../common';

let testDb: TestDb;
let db: Database;
let commits: CommitRepository;

describe('CommitRepository', () => {
	beforeEach(async () => {
		testDb = await createTestDb('arcadia-commit-test');
		db = testDb.db;
		commits = new CommitRepository(db);
	});

	afterEach(async () => {
		await testDb.cleanup();
	});

	describe('create', () => {
		it('persists and returns a valid commit record', async () => {
			const commit = makeCommit();

			await expect(commits.create(commit)).resolves.toEqual(commit);
			await expect(db.get(DbStore.Commits, commit.id)).resolves.toEqual(commit);
		});

		it('returns existing commit without overwriting on duplicate commit ID', async () => {
			const existing = makeCommit();
			const duplicate = makeCommit({ id: existing.id });
			await db.add(DbStore.Commits, existing);

			await expect(commits.create(duplicate)).resolves.toEqual(existing);
			await expect(db.get(DbStore.Commits, existing.id)).resolves.toEqual(existing);
		});

		it('participates in a caller-owned readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const commit = makeCommit();

			await expect(
				withTransaction(db, DbStore.Commits, 'readwrite', undefined, async (tx) => {
					await commits.create(commit, tx);
					throw new AbortError('rollback');
				})
			).rejects.toThrow(AbortError);
			await expect(db.get(DbStore.Commits, commit.id)).resolves.toBeUndefined();
		});

		it('throws ValidationError for invalid commit input without writing', async () => {
			const invalid = makeCommit({ treeId: '' as unknown as ObjectId });

			const rejection = commits.create(invalid);

			await expect(rejection).rejects.toThrow(ValidationError);
			await expect(rejection).rejects.toThrow(/Invalid commit record/);
			await expect(db.get(DbStore.Commits, invalid.id)).resolves.toBeUndefined();
		});

		it('throws ValidationError for invalid commit that references itself as parent', async () => {
			const id = DEFAULT_COMMIT_ID;
			const cycle = makeCommit({ id, parentId: id });

			const rejection = commits.create(cycle);

			await expect(rejection).rejects.toThrow(ValidationError);
			await expect(rejection).rejects.toThrow(/cannot reference itself as its parent/);
			await expect(db.get(DbStore.Commits, cycle.id)).resolves.toBeUndefined();
		});

		it('throws DatabaseError when a duplicate exists and the stored record fails schema validation', async () => {
			const corrupt = makeCommit({ treeId: '' as unknown as ObjectId });
			await db.add(DbStore.Commits, corrupt);

			const duplicate = makeCommit({ id: corrupt.id });

			const rejection = commits.create(duplicate);
			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/Corrupt commit record/);
		});

		it('throws DatabaseError when commit with same ID has different data', async () => {
			const existing = makeCommit({ message: 'existing' });
			await commits.create(existing);

			const duplicate = makeCommit({ id: existing.id, message: 'different' });

			const rejection = commits.create(duplicate);
			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/already exists with different data/);
		});

		it('throws DatabaseError when supplied a readonly transaction', async () => {
			const commit = makeCommit();

			const rejection = withTransaction(db, DbStore.Commits, 'readonly', undefined, (tx) =>
				commits.create(commit, tx as unknown as Parameters<CommitRepository['create']>[1])
			);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(
				/Supplied transaction must be opened in readwrite mode/
			);
			await expect(db.get(DbStore.Commits, commit.id)).resolves.toBeUndefined();
		});
	});

	describe('get', () => {
		it('returns the stored commit when it exists', async () => {
			const existing = makeCommit();
			await db.add(DbStore.Commits, existing);

			await expect(commits.get(existing.id)).resolves.toEqual(existing);
		});

		it('returns null when the commit does not exist', async () => {
			const missingId = DEFAULT_COMMIT_ID;
			await expect(commits.get(missingId)).resolves.toBeNull();
		});

		it('reads uncommitted writes within a caller-owned transaction', async () => {
			const commit = makeCommit();

			await expect(
				withTransaction(db, DbStore.Commits, 'readwrite', undefined, async (tx) => {
					await tx.objectStore(DbStore.Commits).add(commit);
					return commits.get(commit.id, tx);
				})
			).resolves.toEqual(commit);
		});

		it('throws DatabaseError when the stored record fails schema validation', async () => {
			const corrupt = makeCommit({ treeId: '' as unknown as ObjectId });
			await db.add(DbStore.Commits, corrupt);

			const rejection = commits.get(corrupt.id);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/Corrupt commit record/);
		});

		it('throws DatabaseError when supplied a transaction without the commits store', async () => {
			const rejection = withTransaction(db, DbStore.Repos, 'readonly', undefined, (tx) =>
				commits.get(DEFAULT_COMMIT_ID, tx)
			);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(
				/Supplied transaction does not contain required store/
			);
		});
	});

	describe('getAncestors', () => {
		it('returns the starting commit with no ancestors', async () => {
			const existing = makeCommit();
			await db.add(DbStore.Commits, existing);

			await expect(commits.getAncestors(existing.id)).resolves.toEqual([existing]);
		});

		it('returns starting commit and ancestors', async () => {
			const root = makeCommit({ id: makeCommitId(3), parentId: null });
			const parent = makeCommit({ id: makeCommitId(2), parentId: root.id });
			const head = makeCommit({ parentId: parent.id });
			await Promise.all([root, parent, head].map((c) => db.add(DbStore.Commits, c)));

			await expect(commits.getAncestors(head.id)).resolves.toEqual([head, parent, root]);
		});

		it('stops at limit when more ancestors exist', async () => {
			const root = makeCommit({ id: makeCommitId(3), parentId: null });
			const parent = makeCommit({ id: makeCommitId(2), parentId: root.id });
			const head = makeCommit({ parentId: parent.id });
			await Promise.all([root, parent, head].map((c) => db.add(DbStore.Commits, c)));

			await expect(commits.getAncestors(head.id, 2)).resolves.toEqual([head, parent]);
		});

		it('reads uncommitted writes within a caller-owned transaction', async () => {
			const parent = makeCommit({ id: makeCommitId(2), parentId: null });
			const uncommittedHead = makeCommit({ parentId: parent.id });
			await db.add(DbStore.Commits, parent);

			await expect(
				withTransaction(db, DbStore.Commits, 'readwrite', undefined, async (tx) => {
					await tx.objectStore(DbStore.Commits).add(uncommittedHead);
					return commits.getAncestors(uncommittedHead.id, undefined, tx);
				})
			).resolves.toEqual([uncommittedHead, parent]);
		});

		it.each([0, -1, 1.5, NaN, Infinity, 101])(
			'throws ValidationError when limit is %s',
			async (limit) => {
				await expect(commits.getAncestors(DEFAULT_COMMIT_ID, limit)).rejects.toThrow(
					ValidationError
				);
			}
		);

		it('throws NotFoundError when starting commit does not exist', async () => {
			const missingCommitId = DEFAULT_COMMIT_ID;
			await expect(commits.getAncestors(missingCommitId)).rejects.toThrow(NotFoundError);
		});

		it('throws DatabaseError when an ancestor commit is missing', async () => {
			const parent = makeCommit({ id: makeCommitId(2), parentId: null });
			const head = makeCommit({ parentId: parent.id });
			await db.add(DbStore.Commits, head);

			const rejection = commits.getAncestors(head.id);
			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/Missing ancestor commit/);
		});

		it('throws DatabaseError when a cycle exists in the ancestor chain', async () => {
			const id = DEFAULT_COMMIT_ID;
			const cycle = makeCommit({ id, parentId: id });
			await db.add(DbStore.Commits, cycle);

			const rejection = commits.getAncestors(cycle.id);
			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/Cycle detected in commit history at/);
		});

		it('throws DatabaseError when stored record fails schema validation', async () => {
			const invalid = makeCommit({ treeId: '' as unknown as ObjectId });
			await db.add(DbStore.Commits, invalid);

			const rejection = commits.getAncestors(invalid.id);
			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/Corrupt commit record in/);
		});

		it('throws DatabaseError when supplied a transaction without the commits store', async () => {
			const rejection = withTransaction(db, DbStore.Repos, 'readonly', undefined, (tx) =>
				commits.getAncestors(DEFAULT_COMMIT_ID, undefined, tx)
			);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(
				/Supplied transaction does not contain required store/
			);
		});
	});

	describe('delete', () => {
		it('removes an existing commit record', async () => {
			const existing = makeCommit();
			await db.add(DbStore.Commits, existing);

			await commits.delete(existing.id);

			await expect(db.get(DbStore.Commits, existing.id)).resolves.toBeUndefined();
		});

		it('succeeds idempotently when the commit does not exist', async () => {
			const missingId = DEFAULT_COMMIT_ID;
			await expect(commits.delete(missingId)).resolves.toBeUndefined();
		});

		it('participates in a caller-owned readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const existing = makeCommit();
			await db.add(DbStore.Commits, existing);

			await expect(
				withTransaction(db, DbStore.Commits, 'readwrite', undefined, async (tx) => {
					await commits.delete(existing.id, tx);
					throw new AbortError('rollback');
				})
			).rejects.toThrow(AbortError);
			await expect(db.get(DbStore.Commits, existing.id)).resolves.toEqual(existing);
		});

		it('throws DatabaseError when supplied a readonly transaction', async () => {
			const existing = makeCommit();
			await db.add(DbStore.Commits, existing);

			await expect(
				withTransaction(db, DbStore.Commits, 'readonly', undefined, (tx) =>
					commits.delete(
						existing.id,
						tx as unknown as Parameters<CommitRepository['delete']>[1]
					)
				)
			).rejects.toThrow(DatabaseError);
			await expect(db.get(DbStore.Commits, existing.id)).resolves.toEqual(existing);
		});
	});
});
