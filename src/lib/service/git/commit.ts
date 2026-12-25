/**
 * Internal commit persistence and reachability validation service for {@link GitService}.
 */

import * as v from 'valibot';

import {
	MAX_BATCH_SIZE,
	type BlobRepository,
	type CommitRepository,
	type ObjectRepository,
	type RefRepository
} from '#lib/data';
import { DbStore, withTransaction, type Database, type Transaction } from '#lib/db';
import {
	CommitSchema,
	GitBlobSchema,
	GitJsonObjectSchema,
	GitTreeObjectSchema,
	type BlobId,
	type Commit,
	type GitBlob,
	type GitJsonObject,
	type GitObject,
	type GitTreeObject,
	type ObjectId,
	type RefName,
	type RepoId
} from '#lib/model';
import {
	ConflictError,
	CryptoError,
	NotFoundError,
	summarizeIssues,
	ValidationError
} from '#lib/error';

/** Distributive `Omit` preserving discriminated union variants. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** Nominal brand symbol preventing un-prepared records from satisfying {@link Prepared}. */
declare const preparedBrand: unique symbol;

/** Compile-time brand proving a record was hashed and frozen by {@link prepareObjects}, {@link prepareBlobs}, or {@link prepareCommit}. */
export type Prepared<T> = T & { readonly [preparedBrand]: true };

/** Runtime provenance set tracking frozen records produced by {@link prepareObjects}, {@link prepareBlobs}, or {@link prepareCommit}. */
const preparedRecords = new WeakSet<object>();

/** Shared UTF-8 encoder for hashing commit, object, and MIME metadata payloads. */
const textEncoder = new TextEncoder();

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

/**
 * Atomic commit payload containing the prepared commit and any new or modified objects and blobs.
 */
export interface CommitInput {
	/** Prepared commit record to persist. */
	readonly commit: Prepared<Commit>;
	/** New or modified tree/JSON objects referenced by `commit`. */
	readonly objects: readonly Prepared<GitObject>[];
	/** New or modified binary blobs referenced by `objects`. */
	readonly blobs: readonly Prepared<GitBlob>[];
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
		id: RepoId,
		refName: RefName,
		input: CommitInput,
		transaction?: Transaction<'readwrite'>
	): Promise<Commit> {
		if (
			!preparedRecords.has(input.commit) ||
			input.objects.some((obj) => !preparedRecords.has(obj)) ||
			input.blobs.some((blob) => !preparedRecords.has(blob))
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
				const ref = await this.refs.get(id, refName, tx);
				if (!ref) {
					throw new NotFoundError(`Ref (${refName}) does not exist in repo (${id})`);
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
				await this.refs.update(id, refName, createdCommit.id, tx);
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
			if (!dbRootTree) {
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

/**
 * Computes SHA-256 content-addressed IDs for a batch of tree or JSON objects.
 *
 * Call this outside of an IndexedDB transaction before assembling parent trees or passing
 * the resulting {@link Prepared} objects to {@link prepareCommit}.
 *
 * @param objects - Tree or JSON object payloads without content-addressed `id`s.
 * @returns An array of hashed, frozen {@link Prepared} {@link GitObject} records.
 * @throws {ValidationError} If any object fails serialization or schema validation.
 * @throws {CryptoError} If the Web Crypto API is unavailable or SHA-256 hashing fails.
 */
export async function prepareObjects(
	objects: readonly DistributiveOmit<GitObject, 'id'>[]
): Promise<Prepared<GitObject>[]> {
	return Promise.all(
		objects.map((object) => {
			switch (object.type) {
				case 'tree':
					return prepareTreeObject(object);
				case 'json':
					return prepareJsonObject(object);
				default: {
					object satisfies never;
					const rawType = (object as { type?: unknown }).type;
					const typeLabel = typeof rawType === 'string' ? rawType : typeof rawType;
					throw new ValidationError(`Unsupported object type: ${typeLabel}`);
				}
			}
		})
	);
}

/**
 * Computes SHA-256 content-addressed IDs for a batch of binary blobs.
 *
 * Call this outside of an IndexedDB transaction before referencing the resulting blob IDs
 * in tree objects or passing them to {@link prepareCommit}.
 *
 * @param blobs - Binary blob payloads without content-addressed `id`s.
 * @returns An array of hashed, frozen {@link Prepared} {@link GitBlob} records.
 * @throws {ValidationError} If any blob fails payload type or schema validation.
 * @throws {CryptoError} If the Web Crypto API is unavailable or SHA-256 hashing fails.
 */
export async function prepareBlobs(
	blobs: readonly Omit<GitBlob, 'id'>[]
): Promise<Prepared<GitBlob>[]> {
	return Promise.all(
		blobs.map(async (blob) => {
			if (!(blob.data instanceof Uint8Array)) {
				throw new ValidationError('Invalid blob data: expected Uint8Array');
			}

			// Typed arrays with elements cannot be frozen; copy to isolate from caller mutations.
			const data = new Uint8Array(blob.data);
			const mimeBytes = textEncoder.encode(`${blob.mimeType}\0`);
			const payload = new Uint8Array(mimeBytes.length + data.length);
			payload.set(mimeBytes, 0);
			payload.set(data, mimeBytes.length);

			const digest = await sha256(payload);
			const result = v.safeParse(GitBlobSchema, {
				id: digest,
				mimeType: blob.mimeType,
				data
			});
			if (!result.success) {
				throw new ValidationError('Invalid blob record', {
					cause: summarizeIssues(result.issues)
				});
			}

			return markPrepared(result.output);
		})
	);
}

/**
 * Computes the SHA-256 content-addressed ID for a commit and bundles it with prepared
 * objects and blobs into an immutable {@link CommitInput}.
 *
 * Call this outside of an IndexedDB transaction so async Web Crypto hashing does not
 * cause the transaction to auto-commit before passing the result to {@link GitService.createCommit}.
 * Duplicate prepared objects or blobs (by `id`) are deduplicated automatically.
 *
 * @param commit - Commit payload without its content-addressed `id`.
 * @param objects - Prepared tree/JSON objects produced by {@link prepareObjects}.
 * @param blobs - Prepared binary blobs produced by {@link prepareBlobs}.
 * @returns A {@link CommitInput} containing the hashed commit and deduplicated objects and blobs.
 * @throws {ValidationError} If `commit` fails validation or any supplied object/blob was not produced by {@link prepareObjects} / {@link prepareBlobs}.
 * @throws {CryptoError} If the Web Crypto API is unavailable or SHA-256 hashing fails.
 */
export async function prepareCommit(
	commit: Omit<Commit, 'id'>,
	objects: readonly Prepared<GitObject>[] = [],
	blobs: readonly Prepared<GitBlob>[] = []
): Promise<CommitInput> {
	if (
		objects.some((obj) => !preparedRecords.has(obj)) ||
		blobs.some((blob) => !preparedRecords.has(blob))
	) {
		throw new ValidationError(
			'Objects and blobs passed to `prepareCommit()` must be created with `prepareObjects()` / `prepareBlobs()`'
		);
	}

	let serializedCommit: string;
	try {
		serializedCommit = canonicalJson({
			parentId: commit.parentId,
			treeId: commit.treeId,
			message: commit.message,
			createdAt: commit.createdAt
		});
	} catch (error) {
		throw new ValidationError('Commit record is not JSON-serializable', { cause: error });
	}

	const digest = await sha256(serializedCommit);
	const commitResult = v.safeParse(CommitSchema, {
		id: digest,
		parentId: commit.parentId,
		treeId: commit.treeId,
		message: commit.message,
		createdAt: commit.createdAt
	});
	if (!commitResult.success) {
		throw new ValidationError('Invalid commit record', {
			cause: summarizeIssues(commitResult.issues)
		});
	}

	const uniqueObjects = [...new Map(objects.map((obj) => [obj.id, obj])).values()];
	const uniqueBlobs = [...new Map(blobs.map((blob) => [blob.id, blob])).values()];

	return Object.freeze({
		commit: markPrepared(commitResult.output),
		objects: Object.freeze(uniqueObjects),
		blobs: Object.freeze(uniqueBlobs)
	});
}

/** Computes the SHA-256 content-addressed ID for a tree object and freezes its entries. */
async function prepareTreeObject(
	object: Omit<GitTreeObject, 'id'>
): Promise<Prepared<GitTreeObject>> {
	let serializedData: string;
	try {
		serializedData = canonicalJson({ type: 'tree', entries: object.entries });
	} catch (error) {
		throw new ValidationError('Tree object is not JSON-serializable', { cause: error });
	}

	const digest = await sha256(serializedData);
	const result = v.safeParse(GitTreeObjectSchema, {
		type: 'tree',
		id: digest,
		entries: object.entries
	});
	if (!result.success) {
		throw new ValidationError('Invalid tree object record', {
			cause: summarizeIssues(result.issues)
		});
	}

	const validatedTree = result.output;
	for (const entry of Object.values(validatedTree.entries)) {
		Object.freeze(entry);
	}
	Object.freeze(validatedTree.entries);

	return markPrepared(validatedTree);
}

/** Computes the SHA-256 content-addressed ID for a JSON object and deep-freezes its data. */
async function prepareJsonObject(
	object: Omit<GitJsonObject, 'id'>
): Promise<Prepared<GitJsonObject>> {
	let serializedData: string;
	try {
		serializedData = canonicalJson(object.data);
	} catch (error) {
		throw new ValidationError('JSON object is not JSON-serializable', { cause: error });
	}

	const digest = await sha256(`{"type":"json","data":${serializedData}}`);
	const clonedData: unknown = JSON.parse(serializedData);
	const result = v.safeParse(GitJsonObjectSchema, {
		type: 'json',
		id: digest,
		data: clonedData
	});
	if (!result.success) {
		throw new ValidationError('Invalid JSON object record', {
			cause: summarizeIssues(result.issues)
		});
	}

	const validatedJson = result.output;
	deepFreeze(validatedJson.data);

	return markPrepared(validatedJson);
}

/** Computes a lowercase hex SHA-256 digest from a UTF-8 string or binary buffer. */
async function sha256(input: BufferSource | string): Promise<string> {
	if (!globalThis.crypto?.subtle) {
		throw new CryptoError('Web Crypto API is unavailable in this context');
	}

	const bytes = typeof input === 'string' ? textEncoder.encode(input) : input;
	try {
		const digest = await crypto.subtle.digest('SHA-256', bytes);
		return Array.from(new Uint8Array(digest), (byte) =>
			byte.toString(16).padStart(2, '0')
		).join('');
	} catch (error) {
		throw new CryptoError('Failed to compute SHA-256 digest', { cause: error });
	}
}

/** Shallowly freezes `record`, registers its runtime provenance, and brands it {@link Prepared}. */
function markPrepared<T extends object>(record: T): Prepared<T> {
	Object.freeze(record);
	preparedRecords.add(record);
	return record as Prepared<T>;
}

/** Serializes a JSON-compatible value with sorted object keys for deterministic hashing. */
function canonicalJson(value: unknown, seen = new WeakSet<object>()): string {
	if (value === null || typeof value === 'boolean' || typeof value === 'string') {
		return JSON.stringify(value);
	}
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) {
			throw new TypeError('Non-finite number is not valid JSON');
		}
		return JSON.stringify(value);
	}
	if (typeof value !== 'object') {
		throw new TypeError(`Unsupported JSON value type: ${typeof value}`);
	}

	if (seen.has(value)) {
		throw new TypeError('Circular reference in JSON value');
	}
	seen.add(value);

	try {
		if (Array.isArray(value)) {
			const items = Array.from(value, (item) =>
				item === undefined ? 'null' : canonicalJson(item, seen)
			);
			return `[${items.join(',')}]`;
		}

		const proto: unknown = Object.getPrototypeOf(value);
		if (proto !== Object.prototype && proto !== null) {
			throw new TypeError('Unsupported non-plain object in JSON value');
		}

		const record = value as Record<string, unknown>;
		const pairs: string[] = [];
		for (const key of Object.keys(record).sort()) {
			const prop = record[key];
			if (prop !== undefined) {
				pairs.push(`${JSON.stringify(key)}:${canonicalJson(prop, seen)}`);
			}
		}
		return `{${pairs.join(',')}}`;
	} finally {
		seen.delete(value);
	}
}

/** Recursively freezes plain objects and arrays while skipping primitives and typed array views. */
function deepFreeze(value: unknown): void {
	if (value === null || typeof value !== 'object' || ArrayBuffer.isView(value)) {
		return;
	}
	if (Object.isFrozen(value)) {
		return;
	}
	Object.freeze(value);
	for (const prop of Object.values(value)) {
		deepFreeze(prop);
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
