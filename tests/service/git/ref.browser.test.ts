import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { MAX_ANCESTOR_LIMIT } from '#lib/data';
import { DbStore, withTransaction, type Database } from '#lib/db';
import { AppError, ConflictError, NotFoundError, ValidationError } from '#lib/error';
import { afterCursor } from '#lib/model';
import { GitService } from '#lib/service';

import {
	createTestDb,
	DEFAULT_COMMIT_ID,
	DEFAULT_REF_NAME,
	DEFAULT_REPO_ID,
	makeCommit,
	makeCommitId,
	makeRef,
	makeRefName,
	seedRepoAndRef,
	type TestDb
} from '../../common';

let testDb: TestDb;
let db: Database;
let git: GitService;

describe('GitService (ref)', () => {
	beforeEach(async () => {
		testDb = await createTestDb('git-service-ref');
		db = testDb.db;
		git = new GitService(db);
	});

	afterEach(async () => {
		await testDb.cleanup();
	});

	describe('createRef', () => {
		it('creates a new ref pointing to the repository active headRef commitId', async () => {
			const [repo] = await seedRepoAndRef(db, { commitId: DEFAULT_COMMIT_ID });
			const newRefName = 'draft';

			const created = await git.createRef(repo.id, newRefName);

			expect(created).toEqual({
				repoId: repo.id,
				name: newRefName,
				commitId: DEFAULT_COMMIT_ID
			});
			await expect(db.get(DbStore.Refs, [repo.id, created.name])).resolves.toEqual(created);
		});

		it('creates a new ref pointing to an explicit sourceRef commitId', async () => {
			const [repo] = await seedRepoAndRef(db, { commitId: makeCommitId(1) });
			const sourceRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: makeCommitId(2)
			});
			const newRefName = makeRefName(2);
			await db.add(DbStore.Refs, sourceRef);

			const created = await git.createRef(repo.id, newRefName, sourceRef.name);

			expect(created).toEqual({
				repoId: repo.id,
				name: newRefName,
				commitId: sourceRef.commitId
			});
			await expect(db.get(DbStore.Refs, [repo.id, newRefName])).resolves.toEqual(created);
		});

		it('creates a ref without altering the repository active headRef', async () => {
			const [repo] = await seedRepoAndRef(db, {
				commitId: DEFAULT_COMMIT_ID,
				repoOverrides: { headRef: DEFAULT_REF_NAME }
			});
			const newRefName = makeRefName(1);

			await git.createRef(repo.id, newRefName);

			await expect(db.get(DbStore.Repos, repo.id)).resolves.toEqual(repo);
		});

		it('participates in a caller-supplied readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const [repo] = await seedRepoAndRef(db, { commitId: DEFAULT_COMMIT_ID });
			const newRefName = makeRefName(1);

			await expect(
				withTransaction(
					db,
					[DbStore.Refs, DbStore.Repos],
					'readwrite',
					null,
					async (tx) => {
						await git.createRef(repo.id, newRefName, undefined, tx);
						throw new AbortError('rollback');
					}
				)
			).rejects.toThrow(AbortError);

			await expect(db.get(DbStore.Refs, [repo.id, newRefName])).resolves.toBeUndefined();
		});

		it('throws ValidationError when refName fails validation', async () => {
			const [repo] = await seedRepoAndRef(db, { commitId: DEFAULT_COMMIT_ID });

			await expect(git.createRef(repo.id, '')).rejects.toThrow(ValidationError);
		});

		it('throws NotFoundError when the target repository does not exist', async () => {
			await expect(git.createRef(DEFAULT_REPO_ID, makeRefName(1))).rejects.toThrow(
				NotFoundError
			);
		});

		it('throws ConflictError when a ref with the same name already exists in the repository', async () => {
			const [repo, existingRef] = await seedRepoAndRef(db, { commitId: DEFAULT_COMMIT_ID });

			await expect(git.createRef(repo.id, existingRef.name)).rejects.toThrow(ConflictError);
			await expect(db.get(DbStore.Refs, [repo.id, existingRef.name])).resolves.toEqual(
				existingRef
			);
		});

		it('throws NotFoundError when the source ref does not exist', async () => {
			const [repo] = await seedRepoAndRef(db, { commitId: DEFAULT_COMMIT_ID });

			await expect(git.createRef(repo.id, makeRefName(1), makeRefName(2))).rejects.toThrow(
				NotFoundError
			);
		});

		it('throws ConflictError when the source ref has no commit history', async () => {
			const [repo] = await seedRepoAndRef(db, { commitId: null });

			await expect(git.createRef(repo.id, makeRefName(1))).rejects.toThrow(ConflictError);
		});
	});

	describe('getRef', () => {
		it('returns the ref when it exists', async () => {
			const [repo, ref] = await seedRepoAndRef(db);

			await expect(git.getRef(repo.id, ref.name)).resolves.toEqual(ref);
		});

		it('returns null when the ref does not exist', async () => {
			const [repo] = await seedRepoAndRef(db);

			await expect(git.getRef(repo.id, makeRefName(1))).resolves.toBeNull();
		});

		it('reads uncommitted writes within a caller-supplied transaction', async () => {
			const ref = makeRef();

			await expect(
				withTransaction(db, DbStore.Refs, 'readwrite', null, async (tx) => {
					await tx.objectStore(DbStore.Refs).add(ref);
					return git.getRef(ref.repoId, ref.name, tx);
				})
			).resolves.toEqual(ref);
		});
	});

	describe('getPaginatedRefs', () => {
		it('returns a page of refs for the repository', async () => {
			const [repo, defaultRef] = await seedRepoAndRef(db);
			const secondRef = makeRef({ repoId: repo.id, name: makeRefName(1) });
			await db.add(DbStore.Refs, secondRef);

			const page = await git.getPaginatedRefs(repo.id);

			expect(page.entries).toEqual([defaultRef, secondRef]);
			expect(page.beforeCursor).toBeNull();
			expect(page.afterCursor).toBeNull();
		});

		it('returns paginated refs with cursor and limit applied', async () => {
			const [repo, ref0] = await seedRepoAndRef(db, { refName: makeRefName(0) });
			const ref1 = makeRef({ repoId: repo.id, name: makeRefName(1) });
			const ref2 = makeRef({ repoId: repo.id, name: makeRefName(2) });
			await Promise.all([ref1, ref2].map((r) => db.add(DbStore.Refs, r)));

			const page = await git.getPaginatedRefs(repo.id, afterCursor(ref0.name), 1);

			expect(page.entries).toEqual([ref1]);
			expect(page.beforeCursor).not.toBeNull();
			expect(page.afterCursor).not.toBeNull();
		});

		it('reads uncommitted writes within a caller-supplied transaction', async () => {
			const ref = makeRef();

			const page = await withTransaction(db, DbStore.Refs, 'readwrite', null, async (tx) => {
				await tx.objectStore(DbStore.Refs).add(ref);
				return git.getPaginatedRefs(ref.repoId, undefined, undefined, tx);
			});

			expect(page.entries).toEqual([ref]);
		});
	});

	describe('setHeadCommit', () => {
		it('rewinds ref commitId to an ancestor and returns the updated ref', async () => {
			const root = makeCommit({ id: makeCommitId(1), parentId: null });
			const head = makeCommit({ id: makeCommitId(2), parentId: root.id });
			const [repo, ref] = await seedRepoAndRef(db, {
				commitId: head.id
			});
			await Promise.all([root, head].map((c) => db.add(DbStore.Commits, c)));

			const updated = await git.setHeadCommit(repo.id, ref.name, root.id);

			expect(updated).toEqual({
				repoId: repo.id,
				name: ref.name,
				commitId: root.id
			});
			await expect(db.get(DbStore.Refs, [repo.id, ref.name])).resolves.toEqual(updated);
		});

		it('rewinds ref commitId to an ancestor across deep commit history', async () => {
			const totalCommits = MAX_ANCESTOR_LIMIT + 5;
			const commits = Array.from({ length: totalCommits }, (_, i) =>
				makeCommit({
					id: makeCommitId(i + 1),
					parentId: i === 0 ? null : makeCommitId(i)
				})
			);
			const root = commits[0];
			const head = commits[commits.length - 1];
			const [repo, ref] = await seedRepoAndRef(db, {
				commitId: head.id
			});
			await Promise.all(commits.map((c) => db.add(DbStore.Commits, c)));

			const updated = await git.setHeadCommit(repo.id, ref.name, root.id);

			expect(updated.commitId).toBe(root.id);
			await expect(db.get(DbStore.Refs, [repo.id, ref.name])).resolves.toEqual(updated);
		});

		it('returns the existing ref unchanged when commitId already matches the ref commitId', async () => {
			const head = makeCommit({ id: makeCommitId(1), parentId: null });
			const [repo, ref] = await seedRepoAndRef(db, {
				commitId: head.id
			});
			await db.add(DbStore.Commits, head);

			const result = await git.setHeadCommit(repo.id, ref.name, head.id);

			expect(result).toEqual(ref);
			await expect(db.get(DbStore.Refs, [repo.id, ref.name])).resolves.toEqual(ref);
		});

		it('participates in a caller-supplied readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const root = makeCommit({ id: makeCommitId(1), parentId: null });
			const head = makeCommit({ id: makeCommitId(2), parentId: root.id });
			const [repo, ref] = await seedRepoAndRef(db, {
				commitId: head.id
			});
			await Promise.all([root, head].map((c) => db.add(DbStore.Commits, c)));

			await expect(
				withTransaction(
					db,
					[DbStore.Refs, DbStore.Commits],
					'readwrite',
					null,
					async (tx) => {
						await git.setHeadCommit(repo.id, ref.name, root.id, tx);
						throw new AbortError('rollback');
					}
				)
			).rejects.toThrow(AbortError);

			await expect(db.get(DbStore.Refs, [repo.id, ref.name])).resolves.toEqual(ref);
		});

		it('throws NotFoundError when the target commit does not exist', async () => {
			const [repo, ref] = await seedRepoAndRef(db);

			await expect(git.setHeadCommit(repo.id, ref.name, DEFAULT_COMMIT_ID)).rejects.toThrow(
				NotFoundError
			);
		});

		it('throws NotFoundError when the ref does not exist', async () => {
			const targetCommit = makeCommit({ id: makeCommitId(1), parentId: null });
			const [repo] = await seedRepoAndRef(db);
			await db.add(DbStore.Commits, targetCommit);

			await expect(
				git.setHeadCommit(repo.id, makeRefName(1), targetCommit.id)
			).rejects.toThrow(NotFoundError);
		});

		it('throws ConflictError when the ref has no commit history', async () => {
			const targetCommit = makeCommit({ id: makeCommitId(1), parentId: null });
			const [repo, ref] = await seedRepoAndRef(db);
			await db.add(DbStore.Commits, targetCommit);

			await expect(git.setHeadCommit(repo.id, ref.name, targetCommit.id)).rejects.toThrow(
				ConflictError
			);
			await expect(db.get(DbStore.Refs, [repo.id, ref.name])).resolves.toEqual(ref);
		});

		it('throws ValidationError when commitId is not an ancestor of the current ref commitId', async () => {
			const head = makeCommit({ id: makeCommitId(1), parentId: null });
			const unrelated = makeCommit({ id: makeCommitId(2), parentId: null });
			const [repo, ref] = await seedRepoAndRef(db, {
				commitId: head.id
			});
			await Promise.all([head, unrelated].map((c) => db.add(DbStore.Commits, c)));

			await expect(git.setHeadCommit(repo.id, ref.name, unrelated.id)).rejects.toThrow(
				ValidationError
			);
			await expect(db.get(DbStore.Refs, [repo.id, ref.name])).resolves.toEqual(ref);
		});
	});

	describe('deleteRef', () => {
		it('deletes a non-active ref from the repository', async () => {
			const [repo, activeRef] = await seedRepoAndRef(db);
			const branchRef = makeRef({ repoId: repo.id, name: makeRefName(1) });
			await db.add(DbStore.Refs, branchRef);

			await git.deleteRef(repo.id, branchRef.name);

			await expect(db.get(DbStore.Refs, [repo.id, branchRef.name])).resolves.toBeUndefined();
			await expect(db.get(DbStore.Refs, [repo.id, activeRef.name])).resolves.toEqual(
				activeRef
			);
			await expect(db.get(DbStore.Repos, repo.id)).resolves.toEqual(repo);
		});

		it('participates in a caller-supplied readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const [repo] = await seedRepoAndRef(db);
			const branchRef = makeRef({ repoId: repo.id, name: makeRefName(1) });
			await db.add(DbStore.Refs, branchRef);

			await expect(
				withTransaction(
					db,
					[DbStore.Refs, DbStore.Repos],
					'readwrite',
					null,
					async (tx) => {
						await git.deleteRef(repo.id, branchRef.name, tx);
						throw new AbortError('rollback');
					}
				)
			).rejects.toThrow(AbortError);

			await expect(db.get(DbStore.Refs, [repo.id, branchRef.name])).resolves.toEqual(
				branchRef
			);
		});

		it('throws NotFoundError when the repository does not exist', async () => {
			await expect(git.deleteRef(DEFAULT_REPO_ID, makeRefName(1))).rejects.toThrow(
				NotFoundError
			);
		});

		it('throws NotFoundError when the target ref does not exist', async () => {
			const [repo] = await seedRepoAndRef(db);

			await expect(git.deleteRef(repo.id, makeRefName(1))).rejects.toThrow(NotFoundError);
		});

		it('throws ConflictError when attempting to delete the repository active headRef', async () => {
			const [repo, activeRef] = await seedRepoAndRef(db);

			await expect(git.deleteRef(repo.id, activeRef.name)).rejects.toThrow(ConflictError);
			await expect(db.get(DbStore.Refs, [repo.id, activeRef.name])).resolves.toEqual(
				activeRef
			);
		});
	});
});
