/**
 * Data access layer for content-addressed git storage.
 *
 * Provides persistence primitives for managing versioned repositories,
 * branch refs, commits, objects, and binary blobs.
 */

export { BlobRepository } from './blob';
export { CommitRepository, MAX_ANCESTOR_LIMIT } from './commit';
export { RefRepository, MAX_REF_LIMIT } from './ref';
export { RepoRepository } from './repo';
export { ObjectRepository } from './object';
