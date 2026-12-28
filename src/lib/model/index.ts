/**
 * Domain model schemas and types.
 *
 * Re-exports Valibot validation schemas and inferred TypeScript types for
 * content-addressed git-like storage models and typed domain identifiers.
 */

export {
	MAX_OBJECT_SIZE_BYTES,
	MAX_BLOB_SIZE_BYTES,
	MAX_TREE_ENTRIES,
	MAX_TIMESTAMP_MS,
	TimestampSchema,
	nowTimestamp,
	RepoSchema,
	RefSchema,
	CommitSchema,
	TreeEntrySchema,
	GitTreeObjectSchema,
	GitJsonObjectSchema,
	GitObjectSchema,
	GitBlobSchema
} from './git';
export type {
	Timestamp,
	Repo,
	Ref,
	Commit,
	TreeEntry,
	GitTreeObject,
	GitJsonObject,
	GitObject,
	GitBlob
} from './git';

export {
	RepoIdSchema,
	RefNameSchema,
	CommitIdSchema,
	ObjectIdSchema,
	BlobIdSchema
} from './identifier';
export type { RepoId, RefName, CommitId, ObjectId, BlobId } from './identifier';

export { beforeCursor, afterCursor } from './pagination';
export type { BeforeCursor, AfterCursor, KeysetCursor, Page } from './pagination';
