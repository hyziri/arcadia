import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_BATCH_SIZE, ObjectRepository } from '#lib/data';
import { DbStore, withTransaction, type Database } from '#lib/db';
import {
	AppError,
	ConflictError,
	CorruptRecordError,
	DatabaseError,
	NotFoundError,
	TransactionError,
	ValidationError
} from '#lib/error';
import type { CommitId, GitObject, TreeEntry } from '#lib/model';
import {
	GitService,
	prepareBlobs,
	prepareCommit,
	prepareObjects,
	type CommitInput
} from '#lib/service';

import {
	createTestDb,
	DEFAULT_COMMIT_ID,
	DEFAULT_REF_NAME,
	DEFAULT_REPO_ID,
	makeBlob,
	makeBlobId,
	makeBlobInput,
	makeCommit,
	makeCommitId,
	makeCommitInput,
	makeJsonObject,
	makeJsonObjectInput,
	makeObjectId,
	makeRef,
	makeRefName,
	makeRepo,
	makeTreeObject,
	makeTreeObjectInput,
	type TestDb
} from '../../common';

let testDb: TestDb;
let db: Database;
let git: GitService;

async function seedRepoAndRef(
	commitId: CommitId | null = null,
	refName = DEFAULT_REF_NAME
): Promise<void> {
	const repo = makeRepo({ id: DEFAULT_REPO_ID, headRef: refName });
	const ref = makeRef({ repoId: DEFAULT_REPO_ID, name: refName, commitId });
	await db.add(DbStore.Repos, repo);
	await db.add(DbStore.Refs, ref);
}

describe('GitService (commit)', () => {
	beforeEach(async () => {
		testDb = await createTestDb('git-service-commit');
		db = testDb.db;
		git = new GitService(db);
	});

	afterEach(async () => {
		await testDb.cleanup();
	});

	describe('createCommit', () => {
		// createCommit()
		it('creates an initial commit with parentId null and advances ref commitId', async () => {
			await seedRepoAndRef(null);
			const [preppedTree] = await prepareObjects([makeTreeObjectInput()]);
			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: preppedTree.id }),
				[preppedTree]
			);

			const created = await git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input);

			expect(created).toEqual(input.commit);
			await expect(db.get(DbStore.Commits, created.id)).resolves.toEqual(created);
			await expect(db.get(DbStore.Objects, preppedTree.id)).resolves.toEqual(preppedTree);
			await expect(
				db.get(DbStore.Refs, [DEFAULT_REPO_ID, DEFAULT_REF_NAME])
			).resolves.toMatchObject({ commitId: created.id });
		});

		it('appends commit with parentId and advances ref commitId', async () => {
			const parentCommit = makeCommit({ id: makeCommitId(1), parentId: null });
			await db.add(DbStore.Commits, parentCommit);
			await seedRepoAndRef(parentCommit.id);

			const [preppedTree] = await prepareObjects([makeTreeObjectInput()]);
			const input = await prepareCommit(
				makeCommitInput({ parentId: parentCommit.id, treeId: preppedTree.id }),
				[preppedTree]
			);

			const created = await git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input);

			expect(created.parentId).toBe(parentCommit.id);
			await expect(
				db.get(DbStore.Refs, [DEFAULT_REPO_ID, DEFAULT_REF_NAME])
			).resolves.toMatchObject({ commitId: created.id });
		});

		it('persists new nested trees, json objects, and blobs atomically and advances ref commitId', async () => {
			await seedRepoAndRef(null);
			const [[leafJson], [leafBlob]] = await Promise.all([
				prepareObjects([makeJsonObjectInput({ data: { name: 'Aria' } })]),
				prepareBlobs([makeBlobInput({ data: new Uint8Array([1, 2, 3]) })])
			]);
			const [subTree] = await prepareObjects([
				makeTreeObjectInput({
					entries: { 'avatar.bin': { kind: 'blob', id: leafBlob.id } }
				})
			]);
			const [rootTree] = await prepareObjects([
				makeTreeObjectInput({
					entries: {
						'character.json': { kind: 'object', id: leafJson.id },
						assets: { kind: 'object', id: subTree.id }
					}
				})
			]);

			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: rootTree.id }),
				[rootTree, subTree, leafJson],
				[leafBlob]
			);

			const created = await git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input);

			await expect(db.get(DbStore.Commits, created.id)).resolves.toEqual(created);
			await expect(db.get(DbStore.Objects, rootTree.id)).resolves.toEqual(rootTree);
			await expect(db.get(DbStore.Objects, subTree.id)).resolves.toEqual(subTree);
			await expect(db.get(DbStore.Objects, leafJson.id)).resolves.toEqual(leafJson);
			await expect(db.get(DbStore.Blobs, leafBlob.id)).resolves.toEqual(leafBlob);
		});

		it('supports shared DAG nodes when multiple tree entries reference the same objectId or blobId', async () => {
			await seedRepoAndRef(null);
			const [[sharedJson], [sharedBlob]] = await Promise.all([
				prepareObjects([makeJsonObjectInput({ data: { shared: true } })]),
				prepareBlobs([makeBlobInput({ data: new Uint8Array([9, 8]) })])
			]);
			const [rootTree] = await prepareObjects([
				makeTreeObjectInput({
					entries: {
						'a.json': { kind: 'object', id: sharedJson.id },
						'b.json': { kind: 'object', id: sharedJson.id },
						'a.bin': { kind: 'blob', id: sharedBlob.id },
						'b.bin': { kind: 'blob', id: sharedBlob.id }
					}
				})
			]);
			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: rootTree.id }),
				[rootTree, sharedJson],
				[sharedBlob]
			);

			const created = await git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input);
			expect(created.treeId).toBe(rootTree.id);
		});

		it('resolves mixed graphs with both input and already-persisted objects and blobs', async () => {
			await seedRepoAndRef(null);
			const persistedJson = makeJsonObject({ id: makeObjectId(1) });
			const persistedBlob = makeBlob({ id: makeBlobId(1) });
			await db.add(DbStore.Objects, persistedJson);
			await db.add(DbStore.Blobs, persistedBlob);

			const [[newJson], [newBlob]] = await Promise.all([
				prepareObjects([makeJsonObjectInput({ data: { fresh: true } })]),
				prepareBlobs([makeBlobInput({ data: new Uint8Array([4, 5, 6]) })])
			]);
			const [rootTree] = await prepareObjects([
				makeTreeObjectInput({
					entries: {
						'old.json': { kind: 'object', id: persistedJson.id },
						'old.bin': { kind: 'blob', id: persistedBlob.id },
						'new.json': { kind: 'object', id: newJson.id },
						'new.bin': { kind: 'blob', id: newBlob.id }
					}
				})
			]);
			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: rootTree.id }),
				[rootTree, newJson],
				[newBlob]
			);

			const created = await git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input);
			expect(created.treeId).toBe(rootTree.id);
		});

		it('stops traversal at already-persisted DB trees without re-walking their descendants', async () => {
			await seedRepoAndRef(null);
			// Persisted tree references a missing child; createCommit must not walk into DB trees.
			const persistedSubTree = makeTreeObject({
				id: makeObjectId(1),
				entries: { 'missing.json': { kind: 'object', id: makeObjectId(99) } }
			});
			await db.add(DbStore.Objects, persistedSubTree);

			const [rootTree] = await prepareObjects([
				makeTreeObjectInput({
					entries: { sub: { kind: 'object', id: persistedSubTree.id } }
				})
			]);
			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: rootTree.id }),
				[rootTree]
			);

			const existsManySpy = vi.spyOn(ObjectRepository.prototype, 'existsMany');
			try {
				await expect(
					git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input)
				).resolves.toMatchObject({ treeId: rootTree.id });

				expect(existsManySpy).toHaveBeenCalledTimes(1);
				expect(existsManySpy).toHaveBeenCalledWith(
					[persistedSubTree.id],
					expect.anything()
				);
			} finally {
				existsManySpy.mockRestore();
			}
		});

		it('supports cross-branch squashing using an existing persisted treeId with empty objects/blobs', async () => {
			const mainRef = DEFAULT_REF_NAME;
			const draftTree = makeTreeObject({ id: makeObjectId(5) });
			await db.add(DbStore.Objects, draftTree);
			await seedRepoAndRef(null, mainRef);

			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: draftTree.id, message: 'Squash draft' })
			);

			const created = await git.createCommit(DEFAULT_REPO_ID, mainRef, input);
			expect(created.treeId).toBe(draftTree.id);
			await expect(db.get(DbStore.Refs, [DEFAULT_REPO_ID, mainRef])).resolves.toMatchObject({
				commitId: created.id
			});
		});

		it('handles object and blob batches exceeding MAX_BATCH_SIZE across chunked lookups and writes', async () => {
			const count = MAX_BATCH_SIZE + 5;
			await seedRepoAndRef(null);

			const [preppedJsons, preppedBlobs] = await Promise.all([
				prepareObjects(
					Array.from({ length: count }, (_, i) =>
						makeJsonObjectInput({ data: { index: i } })
					)
				),
				prepareBlobs(
					Array.from({ length: count }, (_, i) =>
						makeBlobInput({ data: new Uint8Array([i & 0xff, (i >> 8) & 0xff]) })
					)
				)
			]);

			// Partition across 3 subtrees (70 entries each) to respect MAX_TREE_ENTRIES while exceeding MAX_BATCH_SIZE at one BFS level.
			const subTrees = await prepareObjects(
				[0, 1, 2].map((group) => {
					const entries: Record<string, TreeEntry> = {};
					const start = group * 35;
					const end = Math.min(start + 35, count);
					for (let i = start; i < end; i++) {
						entries[`obj-${i}.json`] = { kind: 'object', id: preppedJsons[i].id };
						entries[`blob-${i}.bin`] = { kind: 'blob', id: preppedBlobs[i].id };
					}
					return makeTreeObjectInput({ entries });
				})
			);

			const [rootTree] = await prepareObjects([
				makeTreeObjectInput({
					entries: {
						'sub-0': { kind: 'object', id: subTrees[0].id },
						'sub-1': { kind: 'object', id: subTrees[1].id },
						'sub-2': { kind: 'object', id: subTrees[2].id }
					}
				})
			]);

			const firstInput = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: rootTree.id }),
				[rootTree, ...subTrees, ...preppedJsons, preppedJsons[0]],
				[...preppedBlobs, preppedBlobs[0]]
			);
			const firstCommit = await git.createCommit(
				DEFAULT_REPO_ID,
				DEFAULT_REF_NAME,
				firstInput
			);

			// Second commit introduces new subtrees referencing all >100 persisted objects and blobs via chunked existsMany().
			const wrapperSubTrees = await prepareObjects(
				subTrees.map((subTree, group) =>
					makeTreeObjectInput({
						entries: {
							...(subTree.type === 'tree' ? subTree.entries : {}),
							[`extra-${group}.json`]: { kind: 'object', id: preppedJsons[0].id }
						}
					})
				)
			);
			const [wrapperRoot] = await prepareObjects([
				makeTreeObjectInput({
					entries: {
						'wrap-0': { kind: 'object', id: wrapperSubTrees[0].id },
						'wrap-1': { kind: 'object', id: wrapperSubTrees[1].id },
						'wrap-2': { kind: 'object', id: wrapperSubTrees[2].id }
					}
				})
			]);
			const wrapperInput = await prepareCommit(
				makeCommitInput({
					parentId: firstCommit.id,
					treeId: wrapperRoot.id,
					message: 'Check > MAX_BATCH_SIZE existsMany lookups'
				}),
				[wrapperRoot, ...wrapperSubTrees]
			);

			await expect(
				git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, wrapperInput)
			).resolves.toMatchObject({ parentId: firstCommit.id, treeId: wrapperRoot.id });
		});

		it('participates in a caller-supplied readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			await seedRepoAndRef(null);

			const [preppedTree] = await prepareObjects([makeTreeObjectInput()]);
			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: preppedTree.id }),
				[preppedTree]
			);

			const stores = [DbStore.Refs, DbStore.Commits, DbStore.Objects, DbStore.Blobs];
			await expect(
				withTransaction(db, stores, 'readwrite', null, async (tx) => {
					await git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input, tx);
					throw new AbortError('rollback');
				})
			).rejects.toThrow(AbortError);

			await expect(db.get(DbStore.Commits, input.commit.id)).resolves.toBeUndefined();
			await expect(db.get(DbStore.Objects, preppedTree.id)).resolves.toBeUndefined();
			await expect(
				db.get(DbStore.Refs, [DEFAULT_REPO_ID, DEFAULT_REF_NAME])
			).resolves.toMatchObject({ commitId: null });
		});

		it.each([
			{
				label: 'input.commit',
				build: async (): Promise<CommitInput> => {
					const tree = makeTreeObject({ id: makeObjectId(1) });
					await db.add(DbStore.Objects, tree);
					const base = await prepareCommit(
						makeCommitInput({ parentId: null, treeId: tree.id })
					);
					return {
						commit: makeCommit({
							parentId: null,
							treeId: tree.id
						}) as CommitInput['commit'],
						objects: base.objects,
						blobs: base.blobs
					};
				}
			},
			{
				label: 'an input object',
				build: async (): Promise<CommitInput> => {
					const tree = makeTreeObject({ id: makeObjectId(1) });
					const base = await prepareCommit(
						makeCommitInput({ parentId: null, treeId: tree.id })
					);
					return {
						commit: base.commit,
						objects: [tree as CommitInput['objects'][number]],
						blobs: base.blobs
					};
				}
			},
			{
				label: 'an input blob',
				build: async (): Promise<CommitInput> => {
					const blob = makeBlob({ id: makeBlobId(1) });
					const tree = makeTreeObject({
						id: makeObjectId(1),
						entries: { 'a.bin': { kind: 'blob', id: blob.id } }
					});
					await db.add(DbStore.Objects, tree);
					const base = await prepareCommit(
						makeCommitInput({ parentId: null, treeId: tree.id })
					);
					return {
						commit: base.commit,
						objects: base.objects,
						blobs: [blob as CommitInput['blobs'][number]]
					};
				}
			}
		])(
			'throws ValidationError when $label was not produced by prepare helpers',
			async ({ build }) => {
				await seedRepoAndRef(null);
				const forgedInput = await build();

				await expect(
					git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, forgedInput)
				).rejects.toThrow(ValidationError);
			}
		);

		it('propagates TransactionError when a supplied transaction lacks readwrite mode or required stores', async () => {
			await seedRepoAndRef(null);
			const tree = makeTreeObject({ id: makeObjectId(1) });
			await db.add(DbStore.Objects, tree);
			const input = await prepareCommit(makeCommitInput({ parentId: null, treeId: tree.id }));

			const readonlyRejection = withTransaction(db, DbStore.Refs, 'readonly', null, (tx) =>
				git.createCommit(
					DEFAULT_REPO_ID,
					DEFAULT_REF_NAME,
					input,
					tx as unknown as Parameters<GitService['createCommit']>[3]
				)
			);
			await expect(readonlyRejection).rejects.toThrow(TransactionError);

			const missingStoreRejection = withTransaction(
				db,
				DbStore.Refs,
				'readwrite',
				null,
				(tx) => git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input, tx)
			);
			await expect(missingStoreRejection).rejects.toThrow(TransactionError);
		});

		it('propagates CorruptRecordError when the stored target ref is corrupt', async () => {
			const badRef = { repoId: DEFAULT_REPO_ID, name: DEFAULT_REF_NAME, commitId: 'bad-id' };
			await db.add(DbStore.Repos, makeRepo());
			await db.add(DbStore.Refs, badRef as unknown as ReturnType<typeof makeRef>);
			const input = await prepareCommit(makeCommitInput({ parentId: null }));

			await expect(
				git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input)
			).rejects.toThrow(CorruptRecordError);
		});

		it('throws NotFoundError when the target ref does not exist', async () => {
			await db.add(DbStore.Repos, makeRepo());
			const input = await prepareCommit(makeCommitInput({ parentId: null }));

			await expect(git.createCommit(DEFAULT_REPO_ID, makeRefName(99), input)).rejects.toThrow(
				NotFoundError
			);
		});

		it('throws ConflictError when commit.parentId is non-null on an empty ref', async () => {
			await seedRepoAndRef(null);
			const input = await prepareCommit(makeCommitInput({ parentId: makeCommitId(1) }));

			await expect(
				git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input)
			).rejects.toThrow(ConflictError);
		});

		it('throws ConflictError when commit.parentId does not match the target ref commitId', async () => {
			await seedRepoAndRef(makeCommitId(1));
			const input = await prepareCommit(makeCommitInput({ parentId: makeCommitId(2) }));

			await expect(
				git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input)
			).rejects.toThrow(ConflictError);
		});

		it('propagates DatabaseError on idempotent collision with differing data', async () => {
			await seedRepoAndRef(null);
			const [preppedTree] = await prepareObjects([makeTreeObjectInput()]);
			const conflictingObject: GitObject = makeJsonObject({
				id: preppedTree.id,
				data: { tampered: true }
			});
			await db.add(DbStore.Objects, conflictingObject);

			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: preppedTree.id }),
				[preppedTree]
			);

			await expect(
				git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input)
			).rejects.toThrow(DatabaseError);
			await expect(db.get(DbStore.Commits, input.commit.id)).resolves.toBeUndefined();
		});

		it('throws ValidationError when commit.treeId in input.objects resolves to a non-tree object', async () => {
			await seedRepoAndRef(null);
			const [preppedJson] = await prepareObjects([makeJsonObjectInput()]);
			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: preppedJson.id }),
				[preppedJson]
			);

			await expect(
				git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input)
			).rejects.toThrow(ValidationError);
		});

		it('throws NotFoundError when commit.treeId does not exist in input.objects or database', async () => {
			await seedRepoAndRef(null);
			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: makeObjectId(404) })
			);

			await expect(
				git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input)
			).rejects.toThrow(NotFoundError);
		});

		it('throws ValidationError when commit.treeId in database resolves to a non-tree object', async () => {
			await seedRepoAndRef(null);
			const json = makeJsonObject({ id: makeObjectId(1) });
			await db.add(DbStore.Objects, json);
			const input = await prepareCommit(makeCommitInput({ parentId: null, treeId: json.id }));

			await expect(
				git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input)
			).rejects.toThrow(ValidationError);
		});

		it('throws NotFoundError when a referenced child object does not exist in input or database', async () => {
			await seedRepoAndRef(null);
			const [preppedTree] = await prepareObjects([
				makeTreeObjectInput({
					entries: { 'missing.json': { kind: 'object', id: makeObjectId(404) } }
				})
			]);
			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: preppedTree.id }),
				[preppedTree]
			);

			await expect(
				git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input)
			).rejects.toThrow(NotFoundError);
		});

		it('throws NotFoundError at the first BFS level with a missing referenced blob in input or database', async () => {
			await seedRepoAndRef(null);
			const missingBlobId = makeBlobId(404);
			const missingChildObjectId = makeObjectId(404);

			const [level2Tree] = await prepareObjects([
				makeTreeObjectInput({
					entries: { 'missing.json': { kind: 'object', id: missingChildObjectId } }
				})
			]);
			const [rootTree] = await prepareObjects([
				makeTreeObjectInput({
					entries: {
						'missing.bin': { kind: 'blob', id: missingBlobId },
						nested: { kind: 'object', id: level2Tree.id }
					}
				})
			]);
			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: rootTree.id }),
				[rootTree, level2Tree]
			);

			const rejection = git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input);
			await expect(rejection).rejects.toThrow(NotFoundError);
			await expect(rejection).rejects.toThrow(new RegExp(`Blob \\(${missingBlobId}\\)`));
		});

		it('throws ValidationError when input.objects contains an object unreachable from commit.treeId', async () => {
			await seedRepoAndRef(null);
			const [rootTree, orphanJson] = await prepareObjects([
				makeTreeObjectInput(),
				makeJsonObjectInput({ data: { orphan: true } })
			]);
			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: rootTree.id }),
				[rootTree, orphanJson]
			);

			await expect(
				git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input)
			).rejects.toThrow(ValidationError);
		});

		it('throws ValidationError when input.blobs contains a blob unreachable from commit.treeId', async () => {
			await seedRepoAndRef(null);
			const [[rootTree], [orphanBlob]] = await Promise.all([
				prepareObjects([makeTreeObjectInput()]),
				prepareBlobs([makeBlobInput({ data: new Uint8Array([7, 7]) })])
			]);
			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: rootTree.id }),
				[rootTree],
				[orphanBlob]
			);

			await expect(
				git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input)
			).rejects.toThrow(ValidationError);
		});
	});

	describe('getCommit', () => {
		it('returns the commit when it exists', async () => {
			const existing = makeCommit();
			await db.add(DbStore.Commits, existing);

			await expect(git.getCommit(existing.id)).resolves.toEqual(existing);
		});

		it('participates in a caller-supplied transaction', async () => {
			const commit = makeCommit();

			await expect(
				withTransaction(db, DbStore.Commits, 'readwrite', null, async (tx) => {
					await tx.objectStore(DbStore.Commits).add(commit);
					return git.getCommit(commit.id, tx);
				})
			).resolves.toEqual(commit);
		});

		it('propagates TransactionError when a supplied transaction lacks the required store', async () => {
			const rejection = withTransaction(db, DbStore.Repos, 'readonly', null, (tx) =>
				git.getCommit(DEFAULT_COMMIT_ID, tx)
			);

			await expect(rejection).rejects.toThrow(TransactionError);
		});
	});

	describe('getCommitAncestors', () => {
		it('returns commitId followed by its ancestors in reverse chronological parent order', async () => {
			const root = makeCommit({ id: makeCommitId(3), parentId: null });
			const parent = makeCommit({ id: makeCommitId(2), parentId: root.id });
			const head = makeCommit({ parentId: parent.id });
			await Promise.all([root, parent, head].map((c) => db.add(DbStore.Commits, c)));

			await expect(git.getCommitAncestors(head.id)).resolves.toEqual([head, parent, root]);
		});

		it('stops at limit when more ancestors exist', async () => {
			const root = makeCommit({ id: makeCommitId(3), parentId: null });
			const parent = makeCommit({ id: makeCommitId(2), parentId: root.id });
			const head = makeCommit({ parentId: parent.id });
			await Promise.all([root, parent, head].map((c) => db.add(DbStore.Commits, c)));

			await expect(git.getCommitAncestors(head.id, 2)).resolves.toEqual([head, parent]);
		});

		it('participates in a caller-supplied transaction', async () => {
			const parent = makeCommit({ id: makeCommitId(2), parentId: null });
			const uncommittedHead = makeCommit({ parentId: parent.id });
			await db.add(DbStore.Commits, parent);

			await expect(
				withTransaction(db, DbStore.Commits, 'readwrite', null, async (tx) => {
					await tx.objectStore(DbStore.Commits).add(uncommittedHead);
					return git.getCommitAncestors(uncommittedHead.id, undefined, tx);
				})
			).resolves.toEqual([uncommittedHead, parent]);
		});

		it('propagates NotFoundError when starting commit does not exist', async () => {
			await expect(git.getCommitAncestors(DEFAULT_COMMIT_ID)).rejects.toThrow(NotFoundError);
		});
	});
});
