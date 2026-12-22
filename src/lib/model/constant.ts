/**
 * Shared validation bounds and size limits for domain model schemas.
 *
 * Centralizes cross-module constraints so identifier and record schemas enforce
 * consistent limits.
 */

/** Maximum character length for git string metadata fields (ref names, commit messages, tree keys, MIME types). */
export const MAX_METADATA_STRING_LENGTH = 255;
