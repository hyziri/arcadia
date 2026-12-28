import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as v from 'valibot';

import { MAX_REF_LIMIT, RefRepository, RepoRepository } from '#lib/data';
import { DbStore, withTransaction, type Database } from '#lib/db';
import { AppError, DatabaseError, NotFoundError } from '#lib/error';
import { RepoIdSchema, type Repo } from '#lib/model';
import { GitService } from '#lib/service';

import {
	createTestDb,
	DEFAULT_REF_NAME,
	DEFAULT_REPO_ID,
	DEFAULT_TIMESTAMP,
	makeCommit,
	makeCommitId,
	makeRef,
	makeRefName,
	makeRepo,
	makeRepoId,
	seedRepoAndRef,
	type TestDb
} from '../../common';

let testDb: TestDb;
let db: Database;
let git: GitService;

describe('GitService (repo)', () => {
	beforeEach(async () => {
		testDb = await createTestDb('git-service-repo');
		db = testDb.db;
		git = new GitService(db);
	});

	afterEach(async () => {
		await testDb.cleanup();
	});

	describe('createRepo', () => {
		it('creates a new repository with a default main ref pointing to null', async () => {
			const before = Date.now();
			const [repo, ref] = await git.createRepo();
			const after = Date.now();

			expect(v.safeParse(RepoIdSchema, repo.id).success).toBe(true);
			expect(repo.headRef).toBe(DEFAULT_REF_NAME);
			expect(repo.createdAt).toBe(repo.updatedAt);
			expect(repo.createdAt).toBeGreaterThanOrEqual(before);
			expect(repo.createdAt).toBeLessThanOrEqual(after);
			expect(ref).toEqual({
				repoId: repo.id,
				name: DEFAULT_REF_NAME,
				commitId: null
			});
			await expect(db.get(DbStore.Repos, repo.id)).resolves.toEqual(repo);
			await expect(db.get(DbStore.Refs, [repo.id, DEFAULT_REF_NAME])).resolves.toEqual(ref);
		});

		it('creates distinct repositories when called multiple times within the same millisecond', async () => {
			const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);

			try {
				const [firstRepo, firstRef] = await git.createRepo();
				const [secondRepo, secondRef] = await git.createRepo();

				expect(firstRepo.id).not.toBe(secondRepo.id);
				await expect(db.get(DbStore.Repos, firstRepo.id)).resolves.toEqual(firstRepo);
				await expect(db.get(DbStore.Repos, secondRepo.id)).resolves.toEqual(secondRepo);
				await expect(
					db.get(DbStore.Refs, [firstRepo.id, DEFAULT_REF_NAME])
				).resolves.toEqual(firstRef);
				await expect(
					db.get(DbStore.Refs, [secondRepo.id, DEFAULT_REF_NAME])
				).resolves.toEqual(secondRef);
			} finally {
				nowSpy.mockRestore();
			}
		});

		it('commits when participating in a caller-supplied readwrite transaction', async () => {
			const [repo, ref] = await withTransaction(
				db,
				[DbStore.Repos, DbStore.Refs],
				'readwrite',
				null,
				(tx) => git.createRepo(tx)
			);

			await expect(db.get(DbStore.Repos, repo.id)).resolves.toEqual(repo);
			await expect(db.get(DbStore.Refs, [repo.id, DEFAULT_REF_NAME])).resolves.toEqual(ref);
		});

		it('participates in a caller-supplied readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			let createdRepo: Repo | undefined;

			await expect(
				withTransaction(
					db,
					[DbStore.Repos, DbStore.Refs],
					'readwrite',
					null,
					async (tx) => {
						[createdRepo] = await git.createRepo(tx);
						throw new AbortError('rollback');
					}
				)
			).rejects.toThrow(AbortError);

			expect(createdRepo).toBeDefined();
			await expect(db.get(DbStore.Repos, createdRepo!.id)).resolves.toBeUndefined();
			await expect(
				db.get(DbStore.Refs, [createdRepo!.id, DEFAULT_REF_NAME])
			).resolves.toBeUndefined();
		});

		it('rolls back repository creation if ref creation fails', async () => {
			const refCreateSpy = vi
				.spyOn(RefRepository.prototype, 'create')
				.mockRejectedValueOnce(new DatabaseError('Failed to create ref'));

			try {
				await expect(git.createRepo()).rejects.toThrow(DatabaseError);
			} finally {
				refCreateSpy.mockRestore();
			}

			await expect(db.getAll(DbStore.Repos)).resolves.toEqual([]);
			await expect(db.getAll(DbStore.Refs)).resolves.toEqual([]);
		});
	});

	describe('forkRepo', () => {
		it('forks a repository with a single ref pointing to null', async () => {
			const [sourceRepo, sourceRef] = await seedRepoAndRef(db, {
				repoOverrides: { createdAt: DEFAULT_TIMESTAMP, updatedAt: DEFAULT_TIMESTAMP }
			});

			const before = Date.now();
			const forked = await git.forkRepo(sourceRepo.id);
			const after = Date.now();

			expect(forked.id).not.toBe(sourceRepo.id);
			expect(v.safeParse(RepoIdSchema, forked.id).success).toBe(true);
			expect(forked.headRef).toBe(sourceRepo.headRef);
			expect(forked.createdAt).toBe(forked.updatedAt);
			expect(forked.createdAt).toBeGreaterThanOrEqual(before);
			expect(forked.createdAt).toBeLessThanOrEqual(after);
			await expect(db.get(DbStore.Repos, forked.id)).resolves.toEqual(forked);
			await expect(db.get(DbStore.Refs, [forked.id, sourceRef.name])).resolves.toEqual({
				repoId: forked.id,
				name: sourceRef.name,
				commitId: null
			});
			await expect(db.get(DbStore.Repos, sourceRepo.id)).resolves.toEqual(sourceRepo);
		});

		it('preserves the source repository headRef on the forked repository', async () => {
			const activeHead = makeRefName(1);
			const [sourceRepo] = await seedRepoAndRef(db, {
				refName: makeRefName(0),
				repoOverrides: { headRef: activeHead }
			});
			await db.add(DbStore.Refs, makeRef({ repoId: sourceRepo.id, name: activeHead }));

			const forked = await git.forkRepo(sourceRepo.id);

			expect(forked.headRef).toBe(activeHead);
			await expect(db.get(DbStore.Repos, forked.id)).resolves.toEqual(forked);
		});

		it('copies multiple paginated refs pointing to shared commits without duplicating history', async () => {
			const refCount = MAX_REF_LIMIT + 5;
			const sharedCommit = makeCommit({ id: makeCommitId(1), parentId: null });
			const sourceRepo = makeRepo({ id: DEFAULT_REPO_ID, headRef: makeRefName(0) });
			await db.add(DbStore.Commits, sharedCommit);
			await db.add(DbStore.Repos, sourceRepo);
			await Promise.all(
				Array.from({ length: refCount }, (_, i) =>
					db.add(
						DbStore.Refs,
						makeRef({
							repoId: sourceRepo.id,
							name: makeRefName(i),
							commitId: i % 2 === 0 ? sharedCommit.id : null
						})
					)
				)
			);

			const forked = await git.forkRepo(sourceRepo.id);

			const allRefs = await db.getAll(DbStore.Refs);
			const forkedRefs = allRefs.filter((r) => r.repoId === forked.id);
			expect(forkedRefs).toHaveLength(refCount);
			for (let i = 0; i < refCount; i++) {
				await expect(db.get(DbStore.Refs, [forked.id, makeRefName(i)])).resolves.toEqual({
					repoId: forked.id,
					name: makeRefName(i),
					commitId: i % 2 === 0 ? sharedCommit.id : null
				});
			}
			await expect(db.getAll(DbStore.Commits)).resolves.toEqual([sharedCommit]);
		});

		it('participates in a caller-supplied readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const [sourceRepo, sourceRef] = await seedRepoAndRef(db);
			let forkedRepo: Repo | undefined;

			await expect(
				withTransaction(
					db,
					[DbStore.Repos, DbStore.Refs],
					'readwrite',
					null,
					async (tx) => {
						forkedRepo = await git.forkRepo(sourceRepo.id, tx);
						throw new AbortError('rollback');
					}
				)
			).rejects.toThrow(AbortError);

			expect(forkedRepo).toBeDefined();
			await expect(db.get(DbStore.Repos, forkedRepo!.id)).resolves.toBeUndefined();
			await expect(
				db.get(DbStore.Refs, [forkedRepo!.id, sourceRef.name])
			).resolves.toBeUndefined();
		});

		it('throws NotFoundError when the source repository does not exist', async () => {
			const rejection = git.forkRepo(DEFAULT_REPO_ID);

			await expect(rejection).rejects.toThrow(NotFoundError);
		});

		it('rolls back created repository when ref creation fails', async () => {
			const [sourceRepo] = await seedRepoAndRef(db);
			const refCreateSpy = vi
				.spyOn(RefRepository.prototype, 'create')
				.mockRejectedValueOnce(new DatabaseError('create failed'));

			try {
				await expect(git.forkRepo(sourceRepo.id)).rejects.toThrow(DatabaseError);
			} finally {
				refCreateSpy.mockRestore();
			}

			await expect(db.getAll(DbStore.Repos)).resolves.toEqual([sourceRepo]);
		});
	});

	describe('getRepo', () => {
		it('returns the repository when it exists', async () => {
			const existing = makeRepo();
			await db.add(DbStore.Repos, existing);

			await expect(git.getRepo(existing.id)).resolves.toEqual(existing);
		});

		it('returns null when the repository does not exist', async () => {
			await expect(git.getRepo(DEFAULT_REPO_ID)).resolves.toBeNull();
		});

		it('reads uncommitted writes within a caller-supplied transaction', async () => {
			const repo = makeRepo();

			await expect(
				withTransaction(db, DbStore.Repos, 'readwrite', null, async (tx) => {
					await tx.objectStore(DbStore.Repos).add(repo);
					return git.getRepo(repo.id, tx);
				})
			).resolves.toEqual(repo);
		});
	});

	describe('getManyRepos', () => {
		it('returns a map of found repositories keyed by id', async () => {
			const first = makeRepo({ id: makeRepoId(1) });
			const second = makeRepo({ id: makeRepoId(2) });
			const missingId = makeRepoId(3);
			await Promise.all([first, second].map((r) => db.add(DbStore.Repos, r)));

			await expect(git.getManyRepos([first.id, second.id, missingId])).resolves.toEqual(
				new Map([
					[first.id, first],
					[second.id, second]
				])
			);
		});

		it('reads uncommitted writes within a caller-supplied transaction', async () => {
			const repo = makeRepo();

			await expect(
				withTransaction(db, DbStore.Repos, 'readwrite', null, async (tx) => {
					await tx.objectStore(DbStore.Repos).add(repo);
					return git.getManyRepos([repo.id], tx);
				})
			).resolves.toEqual(new Map([[repo.id, repo]]));
		});
	});

	describe('setHeadRef', () => {
		it('updates the repository headRef to an existing ref and refreshes updatedAt', async () => {
			const targetRefName = makeRefName(1);
			const [initial] = await seedRepoAndRef(db, {
				refName: targetRefName,
				repoOverrides: {
					headRef: DEFAULT_REF_NAME,
					createdAt: DEFAULT_TIMESTAMP,
					updatedAt: DEFAULT_TIMESTAMP
				}
			});

			const before = Date.now();
			const updated = await git.setHeadRef(initial.id, targetRefName);
			const after = Date.now();

			expect(updated.headRef).toBe(targetRefName);
			expect(updated.createdAt).toBe(initial.createdAt);
			expect(updated.updatedAt).toBeGreaterThanOrEqual(before);
			expect(updated.updatedAt).toBeLessThanOrEqual(after);
			await expect(db.get(DbStore.Repos, initial.id)).resolves.toEqual(updated);
		});

		it('participates in a caller-supplied readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const targetRefName = makeRefName(1);
			const [initial] = await seedRepoAndRef(db, {
				refName: targetRefName,
				repoOverrides: {
					headRef: DEFAULT_REF_NAME,
					createdAt: DEFAULT_TIMESTAMP,
					updatedAt: DEFAULT_TIMESTAMP
				}
			});

			await expect(
				withTransaction(
					db,
					[DbStore.Repos, DbStore.Refs],
					'readwrite',
					null,
					async (tx) => {
						await git.setHeadRef(initial.id, targetRefName, tx);
						throw new AbortError('rollback');
					}
				)
			).rejects.toThrow(AbortError);
			await expect(db.get(DbStore.Repos, initial.id)).resolves.toEqual(initial);
		});

		it('throws NotFoundError when the target ref does not exist in the repository', async () => {
			const initial = makeRepo();
			const missingRefName = makeRefName(1);
			await db.add(DbStore.Repos, initial);

			const rejection = git.setHeadRef(initial.id, missingRefName);

			await expect(rejection).rejects.toThrow(NotFoundError);
			await expect(rejection).rejects.toThrow(/Ref .* not found/);
			await expect(db.get(DbStore.Repos, initial.id)).resolves.toEqual(initial);
		});

		it('throws NotFoundError when the repository does not exist', async () => {
			await db.add(DbStore.Refs, makeRef());

			const rejection = git.setHeadRef(DEFAULT_REPO_ID, DEFAULT_REF_NAME);

			await expect(rejection).rejects.toThrow(NotFoundError);
			await expect(rejection).rejects.toThrow(/repo .* not found/);
		});
	});

	describe('deleteRepo', () => {
		it('deletes a repository and its single ref', async () => {
			const [repo, ref] = await seedRepoAndRef(db);

			await git.deleteRepo(repo.id);

			await expect(db.get(DbStore.Repos, repo.id)).resolves.toBeUndefined();
			await expect(db.get(DbStore.Refs, [repo.id, ref.name])).resolves.toBeUndefined();
		});

		it('paginates and deletes all refs belonging to the repository before deleting the repo', async () => {
			const refCount = MAX_REF_LIMIT + 5;
			const repo = makeRepo({ id: DEFAULT_REPO_ID, headRef: makeRefName(0) });
			await db.add(DbStore.Repos, repo);
			await Promise.all(
				Array.from({ length: refCount }, (_, i) =>
					db.add(DbStore.Refs, makeRef({ repoId: repo.id, name: makeRefName(i) }))
				)
			);

			await git.deleteRepo(repo.id);

			await expect(db.getAll(DbStore.Repos)).resolves.toEqual([]);
			await expect(db.getAll(DbStore.Refs)).resolves.toEqual([]);
		});

		it('does not delete records belonging to other repositories', async () => {
			const [targetRepo] = await seedRepoAndRef(db, { repoId: makeRepoId(1) });
			const [otherRepo, otherRef] = await seedRepoAndRef(db, { repoId: makeRepoId(2) });

			await git.deleteRepo(targetRepo.id);

			await expect(db.get(DbStore.Repos, otherRepo.id)).resolves.toEqual(otherRepo);
			await expect(db.get(DbStore.Refs, [otherRepo.id, otherRef.name])).resolves.toEqual(
				otherRef
			);
		});

		it('participates in a caller-supplied readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const [repo, ref] = await seedRepoAndRef(db);

			await expect(
				withTransaction(
					db,
					[DbStore.Repos, DbStore.Refs],
					'readwrite',
					null,
					async (tx) => {
						await git.deleteRepo(repo.id, tx);
						throw new AbortError('rollback');
					}
				)
			).rejects.toThrow(AbortError);

			await expect(db.get(DbStore.Repos, repo.id)).resolves.toEqual(repo);
			await expect(db.get(DbStore.Refs, [repo.id, ref.name])).resolves.toEqual(ref);
		});

		it('throws NotFoundError when the repository does not exist', async () => {
			const rejection = git.deleteRepo(DEFAULT_REPO_ID);

			await expect(rejection).rejects.toThrow(NotFoundError);
		});

		it('rolls back deleted refs when repo deletion fails', async () => {
			const [repo, ref] = await seedRepoAndRef(db);
			const repoDeleteSpy = vi
				.spyOn(RepoRepository.prototype, 'delete')
				.mockRejectedValueOnce(new DatabaseError('delete failed'));

			try {
				await expect(git.deleteRepo(repo.id)).rejects.toThrow(DatabaseError);
			} finally {
				repoDeleteSpy.mockRestore();
			}

			await expect(db.get(DbStore.Repos, repo.id)).resolves.toEqual(repo);
			await expect(db.get(DbStore.Refs, [repo.id, ref.name])).resolves.toEqual(ref);
		});
	});
});
