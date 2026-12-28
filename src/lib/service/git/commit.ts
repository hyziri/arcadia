/**
 * Internal commit persistence and reachability validation service for {@link GitService}.
 */

import {
	MAX_BATCH_SIZE,
	type BlobRepository,
	type CommitRepository,
	type ObjectRepository,
	type RefRepository
} from '#lib/data';
import { DbStore, withTransaction, type Database, type Transaction } from '#lib/db';
import {
	type BlobId,
	type Commit,
	type GitBlob,
	type GitObject,
	type GitTreeObject,
	type ObjectId,
	type RefName,
	type RepoId
} from '#lib/model';
import { ConflictError, NotFoundError, ValidationError } from '#lib/error';

import { isPreparedRecord, type Prepared, type CommitInput } from './prepare';

/** Shared lookup maps and visited sets for commit graph reachability validation. */
interface GraphWalkState {
	readonly inputObjectsById: ReadonlyMap<ObjectId, Prepared<GitObject>>;
	readonly inputBlobsById: ReadonlyMap<BlobId, Prepared<GitBlob>>;
	readonly visitedObjectIds: Set<ObjectId>;
	readonly visitedBlobIds: Set<BlobId>;
}

/** Unvisited object and blob IDs collected from a single BFS tree frontier. */
interface PendingLevelIds {
	readonly objectIds: Set<ObjectId>;
	readonly blobIds: Set<BlobId>;
}

/** Coordinates atomic commit creation and object/blob reachability validation. */
export class CommitService {
	constructor(
		private readonly db: Database,
		private readonly refs: RefRepository,
		private readonly commits: CommitRepository,
		private readonly objects: ObjectRepository,
		private readonly blobs: BlobRepository
	) {}

	/** Atomically persists a prepared commit, its new objects/blobs, and advances the target ref. */
	async createCommit(
		repoId: RepoId,
		refName: RefName,
		input: CommitInput,
		transaction?: Transaction<'readwrite'>
	): Promise<Commit> {
		if (
			!isPreparedRecord(input.commit) ||
			input.objects.some((obj) => !isPreparedRecord(obj)) ||
			input.blobs.some((blob) => !isPreparedRecord(blob))
		) {
			throw new ValidationError(
				'`CommitInput` records must be created with `prepareCommit()`'
			);
		}

		return withTransaction(
			this.db,
			[DbStore.Refs, DbStore.Commits, DbStore.Objects, DbStore.Blobs],
			'readwrite',
			transaction ?? null,
			async (tx) => {
				const ref = await this.refs.get(repoId, refName, tx);
				if (ref === null) {
					throw new NotFoundError(`Ref (${refName}) does not exist in repo (${repoId})`);
				}

				const parentId = input.commit.parentId;
				if (parentId !== ref.commitId) {
					throw new ConflictError(
						`Commit parent (${parentId ?? 'null'}) does not match ref (${refName}) head (${ref.commitId ?? 'null'})`
					);
				}

				await this.validateCommitGraph(input, tx);

				const uniqueObjects = [...new Map(input.objects.map((o) => [o.id, o])).values()];
				const uniqueBlobs = [...new Map(input.blobs.map((b) => [b.id, b])).values()];

				await Promise.all([
					...chunkIds(uniqueObjects, MAX_BATCH_SIZE).map((chunk) =>
						this.objects.createMany(chunk, tx)
					),
					...chunkIds(uniqueBlobs, MAX_BATCH_SIZE).map((chunk) =>
						this.blobs.createMany(chunk, tx)
					)
				]);

				const createdCommit = await this.commits.create(input.commit, tx);
				await this.refs.update(repoId, refName, createdCommit.id, tx);
				return createdCommit;
			}
		);
	}

	/**
	 * Validates that `input.commit.treeId` and all newly introduced objects and blobs form
	 * a complete, reachable graph with no dangling references or unreachable inputs.
	 *
	 * Walks newly added trees level-by-level (BFS) and stops at objects already in IndexedDB.
	 */
	private async validateCommitGraph(input: CommitInput, transaction: Transaction): Promise<void> {
		const inputObjectsById = new Map<ObjectId, Prepared<GitObject>>(
			input.objects.map((obj) => [obj.id, obj])
		);
		const inputBlobsById = new Map<BlobId, Prepared<GitBlob>>(
			input.blobs.map((blob) => [blob.id, blob])
		);

		const treeId = input.commit.treeId;
		const inputRootTree = inputObjectsById.get(treeId);
		let frontier: GitTreeObject[] = [];

		if (inputRootTree) {
			if (inputRootTree.type !== 'tree') {
				throw new ValidationError(`Object (${treeId}) is not a tree`);
			}
			frontier = [inputRootTree];
		} else {
			const dbRootTree = await this.objects.get(treeId, transaction);
			if (dbRootTree === null) {
				throw new NotFoundError(`Tree object (${treeId}) does not exist in database`);
			}
			if (dbRootTree.type !== 'tree') {
				throw new ValidationError(`Object (${treeId}) is not a tree`);
			}
			// Existing DB trees are already validated; leave frontier empty so only `input` trees are walked.
		}

		const state: GraphWalkState = {
			inputObjectsById,
			inputBlobsById,
			visitedObjectIds: new Set<ObjectId>([treeId]),
			visitedBlobIds: new Set<BlobId>()
		};

		while (frontier.length > 0) {
			const pending = collectPendingLevelIds(frontier, state);
			if (pending.objectIds.size === 0 && pending.blobIds.size === 0) {
				break;
			}

			const { nextFrontier, missingObjectIds, missingBlobIds } = partitionPendingLevel(
				pending,
				state
			);
			await this.assertEntitiesExist(missingObjectIds, missingBlobIds, transaction);
			frontier = nextFrontier;
		}

		for (const obj of input.objects) {
			if (!state.visitedObjectIds.has(obj.id)) {
				throw new ValidationError(
					`Object (${obj.id}) in CommitInput is unreachable from tree (${treeId})`
				);
			}
		}
		for (const blob of input.blobs) {
			if (!state.visitedBlobIds.has(blob.id)) {
				throw new ValidationError(
					`Blob (${blob.id}) in CommitInput is unreachable from tree (${treeId})`
				);
			}
		}
	}

	/** Verifies that all non-input object and blob IDs referenced at a BFS level exist in IndexedDB. */
	private async assertEntitiesExist(
		missingObjectIds: readonly ObjectId[],
		missingBlobIds: readonly BlobId[],
		transaction: Transaction
	): Promise<void> {
		if (missingObjectIds.length === 0 && missingBlobIds.length === 0) {
			return;
		}

		const [existingObjectIds, existingBlobIds] = await Promise.all([
			missingObjectIds.length > 0
				? collectExistingIds(missingObjectIds, (chunk) =>
						this.objects.existsMany(chunk, transaction)
					)
				: Promise.resolve(new Set<ObjectId>()),
			missingBlobIds.length > 0
				? collectExistingIds(missingBlobIds, (chunk) =>
						this.blobs.existsMany(chunk, transaction)
					)
				: Promise.resolve(new Set<BlobId>())
		]);

		for (const objectId of missingObjectIds) {
			if (!existingObjectIds.has(objectId)) {
				throw new NotFoundError(`Object (${objectId}) does not exist`);
			}
		}
		for (const blobId of missingBlobIds) {
			if (!existingBlobIds.has(blobId)) {
				throw new NotFoundError(`Blob (${blobId}) does not exist`);
			}
		}
	}
}

/** Collects unvisited child object and blob IDs referenced by `frontier` trees. */
function collectPendingLevelIds(
	frontier: readonly GitTreeObject[],
	state: GraphWalkState
): PendingLevelIds {
	const objectIds = new Set<ObjectId>();
	const blobIds = new Set<BlobId>();

	for (const tree of frontier) {
		for (const entry of Object.values(tree.entries)) {
			switch (entry.kind) {
				case 'blob':
					if (!state.visitedBlobIds.has(entry.id)) {
						blobIds.add(entry.id);
					}
					break;
				case 'object':
					if (!state.visitedObjectIds.has(entry.id)) {
						objectIds.add(entry.id);
					}
					break;
				default: {
					entry satisfies never;
					const rawKind = (entry as { kind?: unknown }).kind;
					const kindLabel = typeof rawKind === 'string' ? rawKind : typeof rawKind;
					throw new ValidationError(`Unsupported tree entry kind: ${kindLabel}`);
				}
			}
		}
	}

	return { objectIds, blobIds };
}

/**
 * Marks pending IDs visited, queues input trees for the next BFS level, and collects
 * referenced IDs that must be verified in IndexedDB.
 */
function partitionPendingLevel(
	pending: PendingLevelIds,
	state: GraphWalkState
): {
	nextFrontier: GitTreeObject[];
	missingObjectIds: ObjectId[];
	missingBlobIds: BlobId[];
} {
	const nextFrontier: GitTreeObject[] = [];
	const missingObjectIds: ObjectId[] = [];

	for (const objectId of pending.objectIds) {
		state.visitedObjectIds.add(objectId);
		const inputObject = state.inputObjectsById.get(objectId);
		if (inputObject) {
			if (inputObject.type === 'tree') {
				nextFrontier.push(inputObject);
			}
		} else {
			missingObjectIds.push(objectId);
		}
	}

	const missingBlobIds: BlobId[] = [];
	for (const blobId of pending.blobIds) {
		state.visitedBlobIds.add(blobId);
		if (!state.inputBlobsById.has(blobId)) {
			missingBlobIds.push(blobId);
		}
	}

	return { nextFrontier, missingObjectIds, missingBlobIds };
}

/** Checks which IDs exist in IndexedDB across chunks bounded by {@link MAX_BATCH_SIZE}. */
async function collectExistingIds<T>(
	ids: readonly T[],
	checkBatch: (chunk: T[]) => Promise<Set<T>>
): Promise<Set<T>> {
	const results = await Promise.all(chunkIds(ids, MAX_BATCH_SIZE).map(checkBatch));
	const existing = new Set<T>();
	for (const batch of results) {
		for (const id of batch) {
			existing.add(id);
		}
	}
	return existing;
}

/** Splits `items` into fixed-size chunks for bounded repository batch queries. */
function chunkIds<T>(items: readonly T[], size: number): T[][] {
	const chunks: T[][] = [];
	for (let i = 0; i < items.length; i += size) {
		chunks.push(items.slice(i, i + size));
	}
	return chunks;
}
