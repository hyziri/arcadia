/**
 * Typed domain identifiers.
 *
 * Validates that identifier strings are RFC 9562 UUIDv7 values (`RepoId`) or
 * lowercase SHA-256 hex digests (`CommitId`, `ObjectId`, `BlobId`) and brands
 * them so they cannot be mixed or constructed from unvalidated strings.
 *
 * @example
 * ```ts
 * import * as v from 'valibot';
 * import { generateUuidV7, RepoIdSchema } from '#lib/model';
 *
 * const now = Date.now();
 * const repoId = v.parse(RepoIdSchema, generateUuidV7(now));
 * ```
 */

import * as v from 'valibot';

import { ValidationError } from '#lib/error';

import { MAX_METADATA_STRING_LENGTH } from './constant';

/** Maximum 48-bit unsigned millisecond timestamp representable in UUIDv7 (`10889-08-02T05:31:50.655Z`). */
const MAX_UUID_V7_TIMESTAMP_MS = 0xffff_ffff_ffff;

/** Version nibble `7` and RFC 9562 variant `[89ab]`. */
const UUID_V7_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** 64 lowercase hex characters (256-bit SHA-256 digest). */
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;

/** Base schema validating 64-character lowercase SHA-256 hex digests. */
const Sha256Schema = v.pipe(
	v.string(),
	v.length(64),
	v.regex(SHA256_HEX_REGEX, 'must be a valid lowercase SHA-256 hex digest')
);

/** UUIDv7 identifier for a repository. */
export const RepoIdSchema = v.pipe(
	v.string(),
	v.toLowerCase(),
	v.length(36),
	v.regex(UUID_V7_REGEX, 'RepoId must be a valid UUIDv7'),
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

/** Branded UUIDv7 identifier for a repo. */
export type RepoId = v.InferOutput<typeof RepoIdSchema>;
/** Branded non-empty branch or ref name (e.g. `"main"`, `"draft"`). */
export type RefName = v.InferOutput<typeof RefNameSchema>;
/** Branded SHA-256 hex digest identifier for a global commit. */
export type CommitId = v.InferOutput<typeof CommitIdSchema>;
/** Branded SHA-256 hex digest identifier for a global tree or JSON object. */
export type ObjectId = v.InferOutput<typeof ObjectIdSchema>;
/** Branded SHA-256 hex digest identifier for a global binary blob. */
export type BlobId = v.InferOutput<typeof BlobIdSchema>;

/**
 * Generates a lowercase RFC 9562 UUIDv7 string.
 *
 * Encodes the 48-bit big-endian Unix epoch millisecond timestamp in the most
 * significant bits, sets the 4-bit version (`7`) and 2-bit RFC 9562 variant
 * (`0b10`, nibble `8`–`b`), and fills the remaining 74 bits using
 * `crypto.getRandomValues()`.
 *
 * @param timestampMs - Unix epoch timestamp in milliseconds, as an integer from `0` to {@link MAX_UUID_V7_TIMESTAMP_MS} (defaults to `Date.now()`).
 * @returns A 36-character lowercase RFC 9562 UUIDv7 string.
 * @throws {ValidationError} If `timestampMs` is not an integer between `0` and {@link MAX_UUID_V7_TIMESTAMP_MS}.
 */
export function generateUuidV7(timestampMs = Date.now()): string {
	if (
		!Number.isInteger(timestampMs) ||
		timestampMs < 0 ||
		timestampMs > MAX_UUID_V7_TIMESTAMP_MS
	) {
		throw new ValidationError(
			`UUIDv7 timestamp must be an integer between 0 and ${MAX_UUID_V7_TIMESTAMP_MS}, got ${timestampMs}`
		);
	}

	const bytes = new Uint8Array(16);
	crypto.getRandomValues(bytes);

	// 48-bit big-endian Unix epoch milliseconds
	bytes[0] = Math.floor(timestampMs / 0x10000000000) & 0xff;
	bytes[1] = Math.floor(timestampMs / 0x100000000) & 0xff;
	bytes[2] = (timestampMs >>> 24) & 0xff;
	bytes[3] = (timestampMs >>> 16) & 0xff;
	bytes[4] = (timestampMs >>> 8) & 0xff;
	bytes[5] = timestampMs & 0xff;

	// Version 7 (0111) and RFC 9562 variant (0b10, nibble 8-b)
	bytes[6] = (bytes[6] & 0x0f) | 0x70;
	bytes[8] = (bytes[8] & 0x3f) | 0x80;

	const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
