/**
 * Typed domain identifiers.
 *
 * Validates that identifier strings are RFC 9562 UUIDv4 values (`RepoId`) or
 * lowercase SHA-256 hex digests (`CommitId`, `ObjectId`, `BlobId`) and brands
 * them so they cannot be mixed or constructed from unvalidated strings.
 *
 * @example
 * ```ts
 * import * as v from 'valibot';
 * import { RepoIdSchema } from '#lib/model';
 *
 * const repoId = v.parse(RepoIdSchema, crypto.randomUUID());
 * ```
 */

import * as v from 'valibot';

import { MAX_METADATA_STRING_LENGTH } from './constant';

/** Version nibble `4` and RFC 9562 variant `[89ab]`. */
const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** 64 lowercase hex characters (256-bit SHA-256 digest). */
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;

/** Base schema validating 64-character lowercase SHA-256 hex digests. */
const Sha256Schema = v.pipe(
	v.string(),
	v.length(64),
	v.regex(SHA256_HEX_REGEX, 'must be a valid lowercase SHA-256 hex digest')
);

/** UUIDv4 identifier for a repository. */
export const RepoIdSchema = v.pipe(
	v.string(),
	v.toLowerCase(),
	v.length(36),
	v.regex(UUID_V4_REGEX, 'RepoId must be a valid UUIDv4'),
	v.brand('RepoId')
);
/** Non-empty branch or ref name (e.g. `"main"`, `"draft"`). */
export const RefNameSchema = v.pipe(
	v.string(),
	v.minLength(1),
	v.maxLength(MAX_METADATA_STRING_LENGTH),
	v.brand('RefName')
);
/** SHA-256 hex digest of `{ parentId, treeId, message, createdAt }` for a global commit. */
export const CommitIdSchema = v.pipe(Sha256Schema, v.brand('CommitId'));
/** SHA-256 hex digest of `{ type: 'tree', entries }` or `{ type: 'json', data }` for a global object. */
export const ObjectIdSchema = v.pipe(Sha256Schema, v.brand('ObjectId'));
/** SHA-256 hex digest of `{ mimeType, data }` for a global binary blob. */
export const BlobIdSchema = v.pipe(Sha256Schema, v.brand('BlobId'));

/** Branded UUIDv4 identifier for a repo. */
export type RepoId = v.InferOutput<typeof RepoIdSchema>;
/** Branded non-empty branch or ref name (e.g. `"main"`, `"draft"`). */
export type RefName = v.InferOutput<typeof RefNameSchema>;
/** Branded SHA-256 hex digest identifier for a global commit. */
export type CommitId = v.InferOutput<typeof CommitIdSchema>;
/** Branded SHA-256 hex digest identifier for a global tree or JSON object. */
export type ObjectId = v.InferOutput<typeof ObjectIdSchema>;
/** Branded SHA-256 hex digest identifier for a global binary blob. */
export type BlobId = v.InferOutput<typeof BlobIdSchema>;
