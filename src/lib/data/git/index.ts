/**
 * Data access layer for content-addressed git storage.
 *
 * Provides persistence primitives for managing versioned repositories,
 * branch refs, commits, objects, and binary blobs.
 */

export { RepoRepository } from './repo';
export { RefRepository } from './ref';
export { CommitRepository } from './commit';
