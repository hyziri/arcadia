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
	TimestampSchema,
	RefNameSchema,
	RepoSchema,
	RefSchema,
	CommitSchema,
	TreeEntrySchema,
	GitObjectSchema,
	GitBlobSchema
} from './git';
export type { Repo, Ref, Commit, TreeEntry, GitObject, GitBlob } from './git';

export { RepoIdSchema, CommitIdSchema, ObjectIdSchema, BlobIdSchema } from './identifier';
export type { RepoId, CommitId, ObjectId, BlobId } from './identifier';

export { beforeCursor, afterCursor } from './pagination';
export type { BeforeCursor, AfterCursor, KeysetCursor, Page } from './pagination';
