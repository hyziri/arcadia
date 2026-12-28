import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_ANCESTOR_LIMIT, RefRepository } from '#lib/data';
import { DbStore, withTransaction, type Database } from '#lib/db';
import { AppError, ConflictError, DatabaseError, NotFoundError, ValidationError } from '#lib/error';
import { afterCursor } from '#lib/model';
import { GitService } from '#lib/service';

import {
	createTestDb,
	DEFAULT_COMMIT_ID,
	DEFAULT_REF_NAME,
	DEFAULT_REPO_ID,
	makeCommit,
	makeCommitId,
	makeObjectId,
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
			const rejection = git.createRef(DEFAULT_REPO_ID, makeRefName(1));

			await expect(rejection).rejects.toThrow(NotFoundError);
			await expect(rejection).rejects.toThrow(/Repo .* not found/);
		});

		it('throws ConflictError when a ref with the same name already exists in the repository', async () => {
			const [repo, existingRef] = await seedRepoAndRef(db, { commitId: DEFAULT_COMMIT_ID });

			const rejection = git.createRef(repo.id, existingRef.name);

			await expect(rejection).rejects.toThrow(ConflictError);
			await expect(rejection).rejects.toThrow(/Ref .* already exists in repo/);
			await expect(db.get(DbStore.Refs, [repo.id, existingRef.name])).resolves.toEqual(
				existingRef
			);
		});

		it('throws NotFoundError when the source ref does not exist', async () => {
			const [repo] = await seedRepoAndRef(db, { commitId: DEFAULT_COMMIT_ID });

			const rejection = git.createRef(repo.id, makeRefName(1), makeRefName(2));

			await expect(rejection).rejects.toThrow(NotFoundError);
			await expect(rejection).rejects.toThrow(/Source ref .* not found in repo/);
		});

		it('throws ConflictError when the source ref has no commit history', async () => {
			const [repo] = await seedRepoAndRef(db, { commitId: null });

			const rejection = git.createRef(repo.id, makeRefName(1));

			await expect(rejection).rejects.toThrow(ConflictError);
			await expect(rejection).rejects.toThrow(/with no commit history/);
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

			const rejection = git.setHeadCommit(repo.id, ref.name, DEFAULT_COMMIT_ID);

			await expect(rejection).rejects.toThrow(NotFoundError);
			await expect(rejection).rejects.toThrow(/Commit .* not found/);
		});

		it('throws NotFoundError when the ref does not exist', async () => {
			const targetCommit = makeCommit({ id: makeCommitId(1), parentId: null });
			const [repo] = await seedRepoAndRef(db);
			await db.add(DbStore.Commits, targetCommit);

			const rejection = git.setHeadCommit(repo.id, makeRefName(1), targetCommit.id);

			await expect(rejection).rejects.toThrow(NotFoundError);
			await expect(rejection).rejects.toThrow(/Ref .* not found in repo/);
		});

		it('throws ConflictError when the ref has no commit history', async () => {
			const targetCommit = makeCommit({ id: makeCommitId(1), parentId: null });
			const [repo, ref] = await seedRepoAndRef(db);
			await db.add(DbStore.Commits, targetCommit);

			const rejection = git.setHeadCommit(repo.id, ref.name, targetCommit.id);

			await expect(rejection).rejects.toThrow(ConflictError);
			await expect(rejection).rejects.toThrow(
				/Cannot change head commit for ref .* with no commit history/
			);
			await expect(db.get(DbStore.Refs, [repo.id, ref.name])).resolves.toEqual(ref);
		});

		it('throws ConflictError when commitId is not an ancestor of the current ref commitId', async () => {
			const head = makeCommit({ id: makeCommitId(1), parentId: null });
			const unrelated = makeCommit({ id: makeCommitId(2), parentId: null });
			const [repo, ref] = await seedRepoAndRef(db, {
				commitId: head.id
			});
			await Promise.all([head, unrelated].map((c) => db.add(DbStore.Commits, c)));

			const rejection = git.setHeadCommit(repo.id, ref.name, unrelated.id);

			await expect(rejection).rejects.toThrow(ConflictError);
			await expect(rejection).rejects.toThrow(
				/is not an ancestor of the current head commit/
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
			const rejection = git.deleteRef(DEFAULT_REPO_ID, makeRefName(1));

			await expect(rejection).rejects.toThrow(NotFoundError);
			await expect(rejection).rejects.toThrow(/Repo .* not found/);
		});

		it('throws NotFoundError when the target ref does not exist', async () => {
			const [repo] = await seedRepoAndRef(db);

			const rejection = git.deleteRef(repo.id, makeRefName(1));

			await expect(rejection).rejects.toThrow(NotFoundError);
			await expect(rejection).rejects.toThrow(/Ref .* not found in repo/);
		});

		it('throws ConflictError when attempting to delete the repository active headRef', async () => {
			const [repo, activeRef] = await seedRepoAndRef(db);

			await expect(git.deleteRef(repo.id, activeRef.name)).rejects.toThrow(ConflictError);
			await expect(db.get(DbStore.Refs, [repo.id, activeRef.name])).resolves.toEqual(
				activeRef
			);
		});
	});

	describe('mergeRef', () => {
		it('fast-forwards targetRef to sourceRef head commit without deleting sourceRef and returns updated targetRef', async () => {
			const root = makeCommit({ id: makeCommitId(1), parentId: null });
			const head = makeCommit({ id: makeCommitId(2), parentId: root.id });
			const [repo, targetRef] = await seedRepoAndRef(db, {
				commitId: root.id
			});
			const sourceRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: head.id
			});
			await Promise.all([root, head].map((c) => db.add(DbStore.Commits, c)));
			await db.add(DbStore.Refs, sourceRef);

			const updated = await git.mergeRef(repo.id, sourceRef.name, targetRef.name);

			expect(updated).toEqual({
				repoId: repo.id,
				name: targetRef.name,
				commitId: head.id
			});
			await expect(db.get(DbStore.Refs, [repo.id, targetRef.name])).resolves.toEqual(updated);
			await expect(db.get(DbStore.Refs, [repo.id, sourceRef.name])).resolves.toEqual(
				sourceRef
			);
		});

		it('fast-forwards targetRef across deep commit history', async () => {
			const totalCommits = MAX_ANCESTOR_LIMIT + 5;
			const commits = Array.from({ length: totalCommits }, (_, i) =>
				makeCommit({
					id: makeCommitId(i + 1),
					parentId: i === 0 ? null : makeCommitId(i)
				})
			);
			const root = commits[0];
			const head = commits[commits.length - 1];
			const [repo, targetRef] = await seedRepoAndRef(db, {
				commitId: root.id
			});
			const sourceRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: head.id
			});
			await Promise.all(commits.map((c) => db.add(DbStore.Commits, c)));
			await db.add(DbStore.Refs, sourceRef);

			const updated = await git.mergeRef(repo.id, sourceRef.name, targetRef.name);

			expect(updated.commitId).toBe(head.id);
			await expect(db.get(DbStore.Refs, [repo.id, targetRef.name])).resolves.toEqual(updated);
		});

		it('returns targetRef unchanged when sourceRef and targetRef already point to the same commit', async () => {
			const head = makeCommit({ id: makeCommitId(1), parentId: null });
			const [repo, targetRef] = await seedRepoAndRef(db, {
				commitId: head.id
			});
			const sourceRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: head.id
			});
			await db.add(DbStore.Commits, head);
			await db.add(DbStore.Refs, sourceRef);

			const result = await git.mergeRef(repo.id, sourceRef.name, targetRef.name);

			expect(result).toEqual(targetRef);
			await expect(db.get(DbStore.Refs, [repo.id, targetRef.name])).resolves.toEqual(
				targetRef
			);
		});

		it('participates in a caller-supplied readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const root = makeCommit({ id: makeCommitId(1), parentId: null });
			const head = makeCommit({ id: makeCommitId(2), parentId: root.id });
			const [repo, targetRef] = await seedRepoAndRef(db, {
				commitId: root.id
			});
			const sourceRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: head.id
			});
			await Promise.all([root, head].map((c) => db.add(DbStore.Commits, c)));
			await db.add(DbStore.Refs, sourceRef);

			await expect(
				withTransaction(
					db,
					[DbStore.Repos, DbStore.Refs, DbStore.Commits],
					'readwrite',
					null,
					async (tx) => {
						await git.mergeRef(repo.id, sourceRef.name, targetRef.name, tx);
						throw new AbortError('rollback');
					}
				)
			).rejects.toThrow(AbortError);

			await expect(db.get(DbStore.Refs, [repo.id, targetRef.name])).resolves.toEqual(
				targetRef
			);
		});

		it('throws NotFoundError when the repository does not exist', async () => {
			const rejection = git.mergeRef(DEFAULT_REPO_ID, makeRefName(1), DEFAULT_REF_NAME);

			await expect(rejection).rejects.toThrow(NotFoundError);
			await expect(rejection).rejects.toThrow(/Repo .* not found/);
		});

		it('throws NotFoundError when sourceRef does not exist', async () => {
			const [repo, targetRef] = await seedRepoAndRef(db, {
				commitId: DEFAULT_COMMIT_ID
			});

			const rejection = git.mergeRef(repo.id, makeRefName(1), targetRef.name);

			await expect(rejection).rejects.toThrow(NotFoundError);
			await expect(rejection).rejects.toThrow(/Source ref .* not found/);
		});

		it('throws NotFoundError when targetRef does not exist', async () => {
			const [repo, sourceRef] = await seedRepoAndRef(db, {
				commitId: DEFAULT_COMMIT_ID
			});

			const rejection = git.mergeRef(repo.id, sourceRef.name, makeRefName(1));

			await expect(rejection).rejects.toThrow(NotFoundError);
			await expect(rejection).rejects.toThrow(/Target ref .* not found/);
		});

		it('throws ConflictError when sourceRef equals targetRef', async () => {
			const [repo, ref] = await seedRepoAndRef(db, {
				commitId: DEFAULT_COMMIT_ID
			});

			const rejection = git.mergeRef(repo.id, ref.name, ref.name);

			await expect(rejection).rejects.toThrow(ConflictError);
			await expect(rejection).rejects.toThrow(/Cannot merge ref .* into itself/);
		});

		it('throws ConflictError when sourceRef has no commit history', async () => {
			const [repo, targetRef] = await seedRepoAndRef(db, {
				commitId: DEFAULT_COMMIT_ID
			});
			const sourceRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: null
			});
			await db.add(DbStore.Refs, sourceRef);

			const rejection = git.mergeRef(repo.id, sourceRef.name, targetRef.name);

			await expect(rejection).rejects.toThrow(ConflictError);
			await expect(rejection).rejects.toThrow(
				/Cannot merge from source ref .* with no commit history/
			);
		});

		it('throws ConflictError when targetRef has no commit history', async () => {
			const [repo, targetRef] = await seedRepoAndRef(db, {
				commitId: null
			});
			const sourceRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: DEFAULT_COMMIT_ID
			});
			await db.add(DbStore.Refs, sourceRef);

			const rejection = git.mergeRef(repo.id, sourceRef.name, targetRef.name);

			await expect(rejection).rejects.toThrow(ConflictError);
			await expect(rejection).rejects.toThrow(
				/Cannot merge into target ref .* with no commit history/
			);
		});

		it('throws ConflictError when targetRef is not an ancestor of sourceRef', async () => {
			const targetHead = makeCommit({ id: makeCommitId(1), parentId: null });
			const sourceHead = makeCommit({ id: makeCommitId(2), parentId: null });
			const [repo, targetRef] = await seedRepoAndRef(db, {
				commitId: targetHead.id
			});
			const sourceRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: sourceHead.id
			});
			await Promise.all([targetHead, sourceHead].map((c) => db.add(DbStore.Commits, c)));
			await db.add(DbStore.Refs, sourceRef);

			const rejection = git.mergeRef(repo.id, sourceRef.name, targetRef.name);

			await expect(rejection).rejects.toThrow(ConflictError);
			await expect(rejection).rejects.toThrow(/is not an ancestor of source commit/);
			await expect(db.get(DbStore.Refs, [repo.id, targetRef.name])).resolves.toEqual(
				targetRef
			);
		});
	});

	describe('squashRef', () => {
		it('creates a squashed commit on targetRef with sourceRef tree and message, deletes sourceRef, and returns updated targetRef', async () => {
			const root = makeCommit({
				id: makeCommitId(1),
				parentId: null,
				treeId: makeObjectId(1),
				message: 'root'
			});
			const draft1 = makeCommit({
				id: makeCommitId(2),
				parentId: root.id,
				treeId: makeObjectId(2),
				message: 'draft 1'
			});
			const draft2 = makeCommit({
				id: makeCommitId(3),
				parentId: draft1.id,
				treeId: makeObjectId(3),
				message: 'final draft'
			});
			const [repo, targetRef] = await seedRepoAndRef(db, {
				commitId: root.id
			});
			const sourceRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: draft2.id
			});
			await Promise.all([root, draft1, draft2].map((c) => db.add(DbStore.Commits, c)));
			await db.add(DbStore.Refs, sourceRef);

			const before = Date.now();
			const updated = await git.squashRef(repo.id, sourceRef.name, targetRef.name);
			const after = Date.now();

			expect(updated.repoId).toBe(repo.id);
			expect(updated.name).toBe(targetRef.name);
			expect(updated.commitId).not.toBeNull();
			expect(updated.commitId).not.toBe(root.id);
			expect(updated.commitId).not.toBe(draft2.id);

			const squashedCommit = await db.get(DbStore.Commits, updated.commitId!);
			expect(squashedCommit).toBeDefined();
			expect(squashedCommit!.parentId).toBe(root.id);
			expect(squashedCommit!.treeId).toBe(draft2.treeId);
			expect(squashedCommit!.message).toBe(draft2.message);
			expect(squashedCommit!.createdAt).toBeGreaterThanOrEqual(before);
			expect(squashedCommit!.createdAt).toBeLessThanOrEqual(after);

			await expect(db.get(DbStore.Refs, [repo.id, targetRef.name])).resolves.toEqual(updated);
			await expect(db.get(DbStore.Refs, [repo.id, sourceRef.name])).resolves.toBeUndefined();
		});

		it('squashes sourceRef across deep commit history', async () => {
			const totalCommits = MAX_ANCESTOR_LIMIT + 5;
			const commits = Array.from({ length: totalCommits }, (_, i) =>
				makeCommit({
					id: makeCommitId(i + 1),
					parentId: i === 0 ? null : makeCommitId(i),
					treeId: makeObjectId(i + 1),
					message: `commit ${i + 1}`
				})
			);
			const root = commits[0];
			const head = commits[commits.length - 1];
			const [repo, targetRef] = await seedRepoAndRef(db, {
				commitId: root.id
			});
			const sourceRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: head.id
			});
			await Promise.all(commits.map((c) => db.add(DbStore.Commits, c)));
			await db.add(DbStore.Refs, sourceRef);

			const updated = await git.squashRef(repo.id, sourceRef.name, targetRef.name);

			const squashedCommit = await db.get(DbStore.Commits, updated.commitId!);
			expect(squashedCommit).toBeDefined();
			expect(squashedCommit!.parentId).toBe(root.id);
			expect(squashedCommit!.treeId).toBe(head.treeId);
			expect(squashedCommit!.message).toBe(head.message);
			await expect(db.get(DbStore.Refs, [repo.id, sourceRef.name])).resolves.toBeUndefined();
		});

		it('rolls back commit creation and targetRef update if deleting sourceRef fails', async () => {
			const root = makeCommit({ id: makeCommitId(1), parentId: null });
			const head = makeCommit({ id: makeCommitId(2), parentId: root.id });
			const [repo, targetRef] = await seedRepoAndRef(db, {
				commitId: root.id
			});
			const sourceRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: head.id
			});
			await Promise.all([root, head].map((c) => db.add(DbStore.Commits, c)));
			await db.add(DbStore.Refs, sourceRef);

			const refDeleteSpy = vi
				.spyOn(RefRepository.prototype, 'delete')
				.mockRejectedValueOnce(new DatabaseError('delete failed'));

			try {
				await expect(
					git.squashRef(repo.id, sourceRef.name, targetRef.name)
				).rejects.toThrow(DatabaseError);
			} finally {
				refDeleteSpy.mockRestore();
			}

			await expect(db.get(DbStore.Refs, [repo.id, targetRef.name])).resolves.toEqual(
				targetRef
			);
			await expect(db.get(DbStore.Refs, [repo.id, sourceRef.name])).resolves.toEqual(
				sourceRef
			);
			await expect(db.getAll(DbStore.Commits)).resolves.toHaveLength(2);
		});

		it('throws NotFoundError when the repository does not exist', async () => {
			const rejection = git.squashRef(DEFAULT_REPO_ID, makeRefName(1), DEFAULT_REF_NAME);

			await expect(rejection).rejects.toThrow(NotFoundError);
			await expect(rejection).rejects.toThrow(/Repo .* not found/);
		});

		it('throws NotFoundError when sourceRef does not exist', async () => {
			const [repo, targetRef] = await seedRepoAndRef(db, {
				commitId: DEFAULT_COMMIT_ID
			});

			const rejection = git.squashRef(repo.id, makeRefName(1), targetRef.name);

			await expect(rejection).rejects.toThrow(NotFoundError);
			await expect(rejection).rejects.toThrow(/Source ref .* not found/);
		});

		it('throws NotFoundError when targetRef does not exist', async () => {
			const [repo] = await seedRepoAndRef(db, {
				commitId: DEFAULT_COMMIT_ID
			});
			const sourceRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: DEFAULT_COMMIT_ID
			});
			await db.add(DbStore.Refs, sourceRef);

			const rejection = git.squashRef(repo.id, sourceRef.name, makeRefName(2));

			await expect(rejection).rejects.toThrow(NotFoundError);
			await expect(rejection).rejects.toThrow(/Target ref .* not found/);
		});

		it('throws NotFoundError when sourceCommit does not exist', async () => {
			const root = makeCommit({ id: makeCommitId(1), parentId: null });
			const missingHead = makeCommit({ id: makeCommitId(2), parentId: root.id });
			const [repo, targetRef] = await seedRepoAndRef(db, {
				commitId: root.id
			});
			const sourceRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: missingHead.id
			});
			await db.add(DbStore.Commits, root);
			await db.add(DbStore.Refs, sourceRef);

			const rejection = git.squashRef(repo.id, sourceRef.name, targetRef.name);

			await expect(rejection).rejects.toThrow(NotFoundError);
			await expect(rejection).rejects.toThrow(/Commit .* not found/);
		});

		it('throws ConflictError when sourceRef equals targetRef', async () => {
			const [repo] = await seedRepoAndRef(db, {
				commitId: DEFAULT_COMMIT_ID
			});
			const nonActiveRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: DEFAULT_COMMIT_ID
			});
			await db.add(DbStore.Refs, nonActiveRef);

			const rejection = git.squashRef(repo.id, nonActiveRef.name, nonActiveRef.name);

			await expect(rejection).rejects.toThrow(ConflictError);
			await expect(rejection).rejects.toThrow(/Cannot squash ref .* into itself/);
		});

		it('throws ConflictError when sourceRef is the repository active headRef', async () => {
			const [repo, activeRef] = await seedRepoAndRef(db, {
				commitId: DEFAULT_COMMIT_ID
			});
			const targetRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: DEFAULT_COMMIT_ID
			});
			await db.add(DbStore.Refs, targetRef);

			const rejection = git.squashRef(repo.id, activeRef.name, targetRef.name);

			await expect(rejection).rejects.toThrow(ConflictError);
			await expect(rejection).rejects.toThrow(
				/Cannot squash source ref .* because it is the active head ref/
			);
		});

		it('throws ConflictError when sourceRef has no commit history', async () => {
			const [repo, targetRef] = await seedRepoAndRef(db, {
				commitId: DEFAULT_COMMIT_ID
			});
			const sourceRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: null
			});
			await db.add(DbStore.Refs, sourceRef);

			const rejection = git.squashRef(repo.id, sourceRef.name, targetRef.name);

			await expect(rejection).rejects.toThrow(ConflictError);
			await expect(rejection).rejects.toThrow(
				/Cannot squash from source ref .* with no commit history/
			);
		});

		it('throws ConflictError when targetRef has no commit history', async () => {
			const [repo, targetRef] = await seedRepoAndRef(db, {
				commitId: null
			});
			const sourceRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: DEFAULT_COMMIT_ID
			});
			await db.add(DbStore.Refs, sourceRef);

			const rejection = git.squashRef(repo.id, sourceRef.name, targetRef.name);

			await expect(rejection).rejects.toThrow(ConflictError);
			await expect(rejection).rejects.toThrow(
				/Cannot squash into target ref .* with no commit history/
			);
		});

		it('throws ConflictError when sourceRef and targetRef point to the same commit', async () => {
			const head = makeCommit({ id: makeCommitId(1), parentId: null });
			const [repo, targetRef] = await seedRepoAndRef(db, {
				commitId: head.id
			});
			const sourceRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: head.id
			});
			await db.add(DbStore.Commits, head);
			await db.add(DbStore.Refs, sourceRef);

			const rejection = git.squashRef(repo.id, sourceRef.name, targetRef.name);

			await expect(rejection).rejects.toThrow(ConflictError);
			await expect(rejection).rejects.toThrow(
				/Cannot squash source ref .* into target ref .* because they point to the same commit/
			);
		});

		it('throws ConflictError when targetRef is not an ancestor of sourceRef', async () => {
			const targetHead = makeCommit({ id: makeCommitId(1), parentId: null });
			const sourceHead = makeCommit({ id: makeCommitId(2), parentId: null });
			const [repo, targetRef] = await seedRepoAndRef(db, {
				commitId: targetHead.id
			});
			const sourceRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: sourceHead.id
			});
			await Promise.all([targetHead, sourceHead].map((c) => db.add(DbStore.Commits, c)));
			await db.add(DbStore.Refs, sourceRef);

			const rejection = git.squashRef(repo.id, sourceRef.name, targetRef.name);

			await expect(rejection).rejects.toThrow(ConflictError);
			await expect(rejection).rejects.toThrow(/is not an ancestor of source commit/);
			await expect(db.get(DbStore.Refs, [repo.id, targetRef.name])).resolves.toEqual(
				targetRef
			);
			await expect(db.get(DbStore.Refs, [repo.id, sourceRef.name])).resolves.toEqual(
				sourceRef
			);
		});

		it('throws ConflictError when sourceRef changed concurrently to the repository active headRef before write transaction', async () => {
			const root = makeCommit({ id: makeCommitId(1), parentId: null });
			const head = makeCommit({ id: makeCommitId(2), parentId: root.id });
			const [repo, targetRef] = await seedRepoAndRef(db, {
				commitId: root.id
			});
			const sourceRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: head.id
			});
			await Promise.all([root, head].map((c) => db.add(DbStore.Commits, c)));
			await db.add(DbStore.Refs, sourceRef);

			const originalDigest = crypto.subtle.digest.bind(crypto.subtle);
			const digestSpy = vi
				.spyOn(crypto.subtle, 'digest')
				.mockImplementationOnce(async (algorithm, data) => {
					await db.put(DbStore.Repos, { ...repo, headRef: sourceRef.name });
					return originalDigest(algorithm, data);
				});

			try {
				const rejection = git.squashRef(repo.id, sourceRef.name, targetRef.name);

				await expect(rejection).rejects.toThrow(ConflictError);
				await expect(rejection).rejects.toThrow(/became the active head ref concurrently/);
			} finally {
				digestSpy.mockRestore();
			}

			await expect(db.get(DbStore.Refs, [repo.id, targetRef.name])).resolves.toEqual(
				targetRef
			);
			await expect(db.get(DbStore.Refs, [repo.id, sourceRef.name])).resolves.toEqual(
				sourceRef
			);
		});

		it('throws ConflictError when refs change concurrently before write transaction', async () => {
			const root = makeCommit({ id: makeCommitId(1), parentId: null });
			const head = makeCommit({ id: makeCommitId(2), parentId: root.id });
			const newer = makeCommit({ id: makeCommitId(3), parentId: head.id });
			const [repo, targetRef] = await seedRepoAndRef(db, {
				commitId: root.id
			});
			const sourceRef = makeRef({
				repoId: repo.id,
				name: makeRefName(1),
				commitId: head.id
			});
			await Promise.all([root, head, newer].map((c) => db.add(DbStore.Commits, c)));
			await db.add(DbStore.Refs, sourceRef);

			const originalDigest = crypto.subtle.digest.bind(crypto.subtle);
			const digestSpy = vi
				.spyOn(crypto.subtle, 'digest')
				.mockImplementationOnce(async (algorithm, data) => {
					await db.put(DbStore.Refs, { ...sourceRef, commitId: newer.id });
					return originalDigest(algorithm, data);
				});

			try {
				const rejection = git.squashRef(repo.id, sourceRef.name, targetRef.name);

				await expect(rejection).rejects.toThrow(ConflictError);
				await expect(rejection).rejects.toThrow(/Refs changed concurrently/);
			} finally {
				digestSpy.mockRestore();
			}

			await expect(db.get(DbStore.Refs, [repo.id, targetRef.name])).resolves.toEqual(
				targetRef
			);
			await expect(db.get(DbStore.Refs, [repo.id, sourceRef.name])).resolves.toEqual({
				...sourceRef,
				commitId: newer.id
			});
		});
	});
});
