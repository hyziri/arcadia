/**
 * Content-addressed git-like storage models.
 *
 * Defines Valibot schemas and inferred TypeScript types for repositories,
 * per-repo branch refs, global commits, structured tree/JSON objects, and
 * binary blobs used for versioned snapshots and lazy deduplication.
 */

import * as v from 'valibot';

import {
	RepoIdSchema,
	RefNameSchema,
	CommitIdSchema,
	BlobIdSchema,
	ObjectIdSchema
} from './identifier';
import { MAX_METADATA_STRING_LENGTH } from './constant';

/** Maximum valid ECMAScript Date timestamp in milliseconds (+275,760-09-13). */
export const MAX_TIMESTAMP_MS = 8_640_000_000_000_000;

/** Maximum size limit for a git object's data. */
export const MAX_OBJECT_SIZE_BYTES = 1 * 1024 * 1024; // 1 MiB
/** Maximum size limit for a git blob's data. */
export const MAX_BLOB_SIZE_BYTES = 10 * 1024 * 1024; // 10 MiB
/** Maximum allowed entries for git object tree records. */
export const MAX_TREE_ENTRIES = 100;

const textEncoder = new TextEncoder();

/** Non-negative integer Unix epoch timestamp in milliseconds. */
export const TimestampSchema = v.pipe(
	v.number(),
	v.safeInteger(),
	v.minValue(0),
	v.maxValue(MAX_TIMESTAMP_MS),
	v.brand('Timestamp')
);

/**
 * Repository metadata tracking the active branch ref.
 *
 * Scoped to a single versioned entity (such as a character card or chat
 * session) while pointing into globally shared commits and objects.
 */
export const RepoSchema = v.object({
	id: RepoIdSchema,
	headRef: RefNameSchema,
	createdAt: TimestampSchema,
	updatedAt: TimestampSchema
});

/**
 * Per-repository mutable pointer to a commit.
 *
 * Used for active branches (such as `"main"` or a debounced `"draft"` branch)
 * and uniquely identified within a repository by `(repoId, name)`.
 */
export const RefSchema = v.object({
	repoId: RepoIdSchema,
	name: RefNameSchema,
	commitId: v.nullable(CommitIdSchema)
});

/**
 * Immutable history node pointing to a root tree object.
 *
 * Stored globally so cloned repositories and branches can share history without
 * duplicating snapshots. Rejects self-referencing commits (`parentId === id`).
 */
export const CommitSchema = v.pipe(
	v.object({
		id: CommitIdSchema,
		parentId: v.nullable(CommitIdSchema),
		treeId: ObjectIdSchema,
		message: v.pipe(v.string(), v.minLength(1), v.maxLength(MAX_METADATA_STRING_LENGTH)),
		createdAt: TimestampSchema
	}),
	v.forward(
		v.check(
			(commit) => commit.parentId !== commit.id,
			'Commit cannot reference itself as its parent'
		),
		['parentId']
	),
	v.readonly()
);

/**
 * Named child reference inside a tree object.
 *
 * Discriminates between nested {@link GitObject} nodes and leaf {@link GitBlob}
 * assets so garbage collection can traverse the object graph without knowing
 * domain schemas.
 */
export const TreeEntrySchema = v.variant('kind', [
	v.pipe(v.object({ kind: v.literal('object'), id: ObjectIdSchema }), v.readonly()),
	v.pipe(v.object({ kind: v.literal('blob'), id: BlobIdSchema }), v.readonly())
]);

/**
 * Immutable directory-like tree node in the global object store.
 *
 * Maps named entries to child {@link TreeEntry} references so commits form a
 * traversable Merkle graph.
 */
export const GitTreeObjectSchema = v.pipe(
	v.object({
		type: v.literal('tree'),
		id: ObjectIdSchema,
		entries: v.pipe(
			v.record(
				v.pipe(v.string(), v.minLength(1), v.maxLength(MAX_METADATA_STRING_LENGTH)),
				TreeEntrySchema
			),
			v.maxEntries(MAX_TREE_ENTRIES),
			v.readonly()
		)
	}),
	v.readonly()
);

/**
 * Immutable JSON leaf node in the global object store.
 *
 * Stores serialized domain data such as character state or chat messages under
 * its content-addressed SHA-256 ID.
 */
export const GitJsonObjectSchema = v.pipe(
	v.object({
		type: v.literal('json'),
		id: ObjectIdSchema,
		data: v.pipe(
			v.unknown(),
			v.check(
				isWithinObjectSizeLimit,
				`JSON object data must be JSON-serializable and not exceed ${MAX_OBJECT_SIZE_BYTES} bytes`
			)
		)
	}),
	v.readonly()
);

/**
 * Immutable content-addressed node in the global object store.
 *
 * Discriminates between {@link GitTreeObjectSchema} directory nodes and
 * {@link GitJsonObjectSchema} data leaves.
 */
export const GitObjectSchema = v.variant('type', [GitTreeObjectSchema, GitJsonObjectSchema]);

/**
 * Immutable content-addressed binary payload in the global blob store.
 *
 * Used for media assets such as character card PNGs so identical bytes are
 * stored once across commits and cloned repositories.
 */
export const GitBlobSchema = v.pipe(
	v.object({
		id: BlobIdSchema,
		mimeType: v.pipe(
			v.string(),
			v.minLength(1),
			v.maxLength(MAX_METADATA_STRING_LENGTH),
			v.check((mime) => !mime.includes('\0'), 'MIME type must not contain null bytes')
		),
		data: v.pipe(v.instance(Uint8Array), v.maxLength(MAX_BLOB_SIZE_BYTES))
	}),
	v.readonly()
);

/** Branded Unix epoch timestamp in milliseconds. */
export type Timestamp = v.InferOutput<typeof TimestampSchema>;

/** Repository metadata record. */
export type Repo = v.InferOutput<typeof RepoSchema>;

/** Per-repository mutable branch pointer. */
export type Ref = v.InferOutput<typeof RefSchema>;

/** Immutable commit snapshot node. */
export type Commit = v.InferOutput<typeof CommitSchema>;

/** Child reference entry inside a tree {@link GitObject}. */
export type TreeEntry = v.InferOutput<typeof TreeEntrySchema>;

/** Immutable tree node in the global object store. */
export type GitTreeObject = v.InferOutput<typeof GitTreeObjectSchema>;

/** Immutable JSON leaf node in the global object store. */
export type GitJsonObject = v.InferOutput<typeof GitJsonObjectSchema>;

/** Immutable tree or JSON node in the global object store. */
export type GitObject = v.InferOutput<typeof GitObjectSchema>;

/** Immutable binary asset in the global blob store. */
export type GitBlob = v.InferOutput<typeof GitBlobSchema>;

/**
 * Returns the current Unix epoch time as a branded {@link Timestamp}.
 *
 * @returns Schema-validated millisecond timestamp from `Date.now()`.
 */
export function nowTimestamp(): Timestamp {
	return v.parse(TimestampSchema, Date.now());
}

/** Returns whether `value` is JSON-serializable and within {@link MAX_OBJECT_SIZE_BYTES} UTF-8 bytes. */
function isWithinObjectSizeLimit(value: unknown): boolean {
	let serialized: string | undefined;
	try {
		serialized = JSON.stringify(value);
	} catch {
		return false;
	}

	if (serialized === undefined) {
		return false;
	}
	if (serialized.length > MAX_OBJECT_SIZE_BYTES) {
		return false;
	}
	if (serialized.length * 3 <= MAX_OBJECT_SIZE_BYTES) {
		return true;
	}

	return textEncoder.encode(serialized).byteLength <= MAX_OBJECT_SIZE_BYTES;
}
