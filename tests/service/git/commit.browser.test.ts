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
import { GitService, prepareCommit, type CommitInput } from '#lib/service';

import {
	createTestDb,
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
			const treeInput = makeTreeObjectInput();
			const preppedTree = (await prepareCommit(makeCommitInput(), [treeInput])).objects[0];
			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: preppedTree.id }),
				[treeInput]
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

			const treeInput = makeTreeObjectInput();
			const preppedTree = (await prepareCommit(makeCommitInput(), [treeInput])).objects[0];
			const input = await prepareCommit(
				makeCommitInput({ parentId: parentCommit.id, treeId: preppedTree.id }),
				[treeInput]
			);

			const created = await git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input);

			expect(created.parentId).toBe(parentCommit.id);
			await expect(
				db.get(DbStore.Refs, [DEFAULT_REPO_ID, DEFAULT_REF_NAME])
			).resolves.toMatchObject({ commitId: created.id });
		});

		it('persists new nested trees, json objects, and blobs atomically and advances ref commitId', async () => {
			await seedRepoAndRef(null);
			const jsonInput = makeJsonObjectInput({ data: { name: 'Aria' } });
			const blobInput = makeBlobInput({ data: new Uint8Array([1, 2, 3]) });
			const leafPrep = await prepareCommit(makeCommitInput(), [jsonInput], [blobInput]);
			const leafJson = leafPrep.objects[0];
			const leafBlob = leafPrep.blobs[0];

			const subTreeInput = makeTreeObjectInput({
				entries: {
					'avatar.bin': { kind: 'blob', id: leafBlob.id }
				}
			});
			const subTreePrep = await prepareCommit(makeCommitInput(), [subTreeInput]);
			const subTree = subTreePrep.objects[0];

			const rootTreeInput = makeTreeObjectInput({
				entries: {
					'character.json': { kind: 'object', id: leafJson.id },
					assets: { kind: 'object', id: subTree.id }
				}
			});
			const rootTreePrep = await prepareCommit(makeCommitInput(), [rootTreeInput]);
			const rootTree = rootTreePrep.objects[0];

			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: rootTree.id }),
				[rootTreeInput, subTreeInput, jsonInput],
				[blobInput]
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
			const jsonInput = makeJsonObjectInput({ data: { shared: true } });
			const blobInput = makeBlobInput({ data: new Uint8Array([9, 8]) });
			const leafPrep = await prepareCommit(makeCommitInput(), [jsonInput], [blobInput]);
			const jsonId = leafPrep.objects[0].id;
			const blobId = leafPrep.blobs[0].id;

			const rootTreeInput = makeTreeObjectInput({
				entries: {
					'a.json': { kind: 'object', id: jsonId },
					'b.json': { kind: 'object', id: jsonId },
					'a.bin': { kind: 'blob', id: blobId },
					'b.bin': { kind: 'blob', id: blobId }
				}
			});
			const rootTreeId = (await prepareCommit(makeCommitInput(), [rootTreeInput])).objects[0]
				.id;
			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: rootTreeId }),
				[rootTreeInput, jsonInput],
				[blobInput]
			);

			const created = await git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input);
			expect(created.treeId).toBe(rootTreeId);
		});

		it('resolves mixed graphs with both input and already-persisted objects and blobs', async () => {
			await seedRepoAndRef(null);
			const persistedJson = makeJsonObject({ id: makeObjectId(1) });
			const persistedBlob = makeBlob({ id: makeBlobId(1) });
			await db.add(DbStore.Objects, persistedJson);
			await db.add(DbStore.Blobs, persistedBlob);

			const newJsonInput = makeJsonObjectInput({ data: { fresh: true } });
			const newBlobInput = makeBlobInput({ data: new Uint8Array([4, 5, 6]) });
			const newPrep = await prepareCommit(makeCommitInput(), [newJsonInput], [newBlobInput]);

			const rootTreeInput = makeTreeObjectInput({
				entries: {
					'old.json': { kind: 'object', id: persistedJson.id },
					'old.bin': { kind: 'blob', id: persistedBlob.id },
					'new.json': { kind: 'object', id: newPrep.objects[0].id },
					'new.bin': { kind: 'blob', id: newPrep.blobs[0].id }
				}
			});
			const rootTreeId = (await prepareCommit(makeCommitInput(), [rootTreeInput])).objects[0]
				.id;
			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: rootTreeId }),
				[rootTreeInput, newJsonInput],
				[newBlobInput]
			);

			const created = await git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input);
			expect(created.treeId).toBe(rootTreeId);
		});

		it('stops traversal at already-persisted DB trees without re-walking their descendants', async () => {
			await seedRepoAndRef(null);
			// Persisted tree references a missing child; createCommit must not walk into DB trees.
			const persistedSubTree = makeTreeObject({
				id: makeObjectId(1),
				entries: { 'missing.json': { kind: 'object', id: makeObjectId(99) } }
			});
			await db.add(DbStore.Objects, persistedSubTree);

			const rootTreeInput = makeTreeObjectInput({
				entries: { sub: { kind: 'object', id: persistedSubTree.id } }
			});
			const rootTreeId = (await prepareCommit(makeCommitInput(), [rootTreeInput])).objects[0]
				.id;
			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: rootTreeId }),
				[rootTreeInput]
			);

			const existsManySpy = vi.spyOn(ObjectRepository.prototype, 'existsMany');
			try {
				await expect(
					git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input)
				).resolves.toMatchObject({ treeId: rootTreeId });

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

			const jsonInputs = Array.from({ length: count }, (_, i) =>
				makeJsonObjectInput({ data: { index: i } })
			);
			const blobInputs = Array.from({ length: count }, (_, i) =>
				makeBlobInput({ data: new Uint8Array([i & 0xff, (i >> 8) & 0xff]) })
			);
			const leafPrep = await prepareCommit(makeCommitInput(), jsonInputs, blobInputs);

			// Partition across 3 subtrees (70 entries each) to respect MAX_TREE_ENTRIES while exceeding MAX_BATCH_SIZE at one BFS level.
			const subTrees = [0, 1, 2].map((group) => {
				const entries: Record<string, TreeEntry> = {};
				const start = group * 35;
				const end = Math.min(start + 35, count);
				for (let i = start; i < end; i++) {
					entries[`obj-${i}.json`] = { kind: 'object', id: leafPrep.objects[i].id };
					entries[`blob-${i}.bin`] = { kind: 'blob', id: leafPrep.blobs[i].id };
				}
				return makeTreeObjectInput({ entries });
			});
			const subTreePrep = await prepareCommit(makeCommitInput(), subTrees);

			const rootTreeInput = makeTreeObjectInput({
				entries: {
					'sub-0': { kind: 'object', id: subTreePrep.objects[0].id },
					'sub-1': { kind: 'object', id: subTreePrep.objects[1].id },
					'sub-2': { kind: 'object', id: subTreePrep.objects[2].id }
				}
			});
			const rootTreeId = (await prepareCommit(makeCommitInput(), [rootTreeInput])).objects[0]
				.id;

			const firstInput = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: rootTreeId }),
				[rootTreeInput, ...subTrees, ...jsonInputs, jsonInputs[0]],
				[...blobInputs, blobInputs[0]]
			);
			const firstCommit = await git.createCommit(
				DEFAULT_REPO_ID,
				DEFAULT_REF_NAME,
				firstInput
			);

			// Second commit introduces new subtrees referencing all >100 persisted objects and blobs via chunked existsMany().
			const wrapperSubTrees = subTrees.map((subTree, group) =>
				makeTreeObjectInput({
					entries: {
						...subTree.entries,
						[`extra-${group}.json`]: { kind: 'object', id: leafPrep.objects[0].id }
					}
				})
			);
			const wrapperSubPrep = await prepareCommit(makeCommitInput(), wrapperSubTrees);
			const wrapperRootInput = makeTreeObjectInput({
				entries: {
					'wrap-0': { kind: 'object', id: wrapperSubPrep.objects[0].id },
					'wrap-1': { kind: 'object', id: wrapperSubPrep.objects[1].id },
					'wrap-2': { kind: 'object', id: wrapperSubPrep.objects[2].id }
				}
			});
			const wrapperRootId = (await prepareCommit(makeCommitInput(), [wrapperRootInput]))
				.objects[0].id;
			const wrapperInput = await prepareCommit(
				makeCommitInput({
					parentId: firstCommit.id,
					treeId: wrapperRootId,
					message: 'Check > MAX_BATCH_SIZE existsMany lookups'
				}),
				[wrapperRootInput, ...wrapperSubTrees]
			);

			await expect(
				git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, wrapperInput)
			).resolves.toMatchObject({ parentId: firstCommit.id, treeId: wrapperRootId });
		});

		it('participates in a caller-supplied readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			await seedRepoAndRef(null);

			const treeInput = makeTreeObjectInput();
			const preppedTree = (await prepareCommit(makeCommitInput(), [treeInput])).objects[0];
			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: preppedTree.id }),
				[treeInput]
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
			'throws ValidationError when $label was not produced by prepareCommit',
			async ({ build }) => {
				await seedRepoAndRef(null);
				const forgedInput = await build();

				await expect(
					git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, forgedInput)
				).rejects.toThrow(ValidationError);
			}
		);

		it('propagates TransactionError when a supplied transaction is readonly', async () => {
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
			const treeInput = makeTreeObjectInput();
			const preppedTree = (await prepareCommit(makeCommitInput(), [treeInput])).objects[0];
			// Store a conflicting object under the same content-addressed ID.
			const conflictingObject: GitObject = makeJsonObject({
				id: preppedTree.id,
				data: { tampered: true }
			});
			await db.add(DbStore.Objects, conflictingObject);

			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: preppedTree.id }),
				[treeInput]
			);

			await expect(
				git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input)
			).rejects.toThrow(DatabaseError);
			await expect(db.get(DbStore.Commits, input.commit.id)).resolves.toBeUndefined();
		});

		// validateCommitGraph()
		it('throws ValidationError when commit.treeId in input.objects resolves to a non-tree object', async () => {
			await seedRepoAndRef(null);
			const jsonInput = makeJsonObjectInput();
			const preppedJson = (await prepareCommit(makeCommitInput(), [jsonInput])).objects[0];
			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: preppedJson.id }),
				[jsonInput]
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
			const treeInput = makeTreeObjectInput({
				entries: { 'missing.json': { kind: 'object', id: makeObjectId(404) } }
			});
			const treeId = (await prepareCommit(makeCommitInput(), [treeInput])).objects[0].id;
			const input = await prepareCommit(makeCommitInput({ parentId: null, treeId }), [
				treeInput
			]);

			await expect(
				git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input)
			).rejects.toThrow(NotFoundError);
		});

		it('throws NotFoundError at the first BFS level with a missing referenced blob in input or database', async () => {
			await seedRepoAndRef(null);
			const missingBlobId = makeBlobId(404);
			const missingChildObjectId = makeObjectId(404);

			const level2TreeInput = makeTreeObjectInput({
				entries: { 'missing.json': { kind: 'object', id: missingChildObjectId } }
			});
			const level2TreeId = (await prepareCommit(makeCommitInput(), [level2TreeInput]))
				.objects[0].id;

			const rootTreeInput = makeTreeObjectInput({
				entries: {
					'missing.bin': { kind: 'blob', id: missingBlobId },
					nested: { kind: 'object', id: level2TreeId }
				}
			});
			const rootTreeId = (await prepareCommit(makeCommitInput(), [rootTreeInput])).objects[0]
				.id;
			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: rootTreeId }),
				[rootTreeInput, level2TreeInput]
			);

			const rejection = git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input);
			await expect(rejection).rejects.toThrow(NotFoundError);
			await expect(rejection).rejects.toThrow(new RegExp(`Blob \\(${missingBlobId}\\)`));
		});

		it('throws ValidationError when input.objects contains an object unreachable from commit.treeId', async () => {
			await seedRepoAndRef(null);
			const rootTreeInput = makeTreeObjectInput();
			const orphanJsonInput = makeJsonObjectInput({ data: { orphan: true } });
			const rootTreeId = (await prepareCommit(makeCommitInput(), [rootTreeInput])).objects[0]
				.id;
			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: rootTreeId }),
				[rootTreeInput, orphanJsonInput]
			);

			await expect(
				git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input)
			).rejects.toThrow(ValidationError);
		});

		it('throws ValidationError when input.blobs contains a blob unreachable from commit.treeId', async () => {
			await seedRepoAndRef(null);
			const rootTreeInput = makeTreeObjectInput();
			const orphanBlobInput = makeBlobInput({ data: new Uint8Array([7, 7]) });
			const rootTreeId = (await prepareCommit(makeCommitInput(), [rootTreeInput])).objects[0]
				.id;
			const input = await prepareCommit(
				makeCommitInput({ parentId: null, treeId: rootTreeId }),
				[rootTreeInput],
				[orphanBlobInput]
			);

			await expect(
				git.createCommit(DEFAULT_REPO_ID, DEFAULT_REF_NAME, input)
			).rejects.toThrow(ValidationError);
		});
	});
});
