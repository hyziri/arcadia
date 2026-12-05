import { describe, expect, it } from 'vitest';
import * as v from 'valibot';

import { BlobIdSchema, CommitIdSchema, ObjectIdSchema, RepoIdSchema } from '#lib/model';

const VALID_UUID_V7 = '019576a8-5b4c-7abc-8def-0123456789ab';
const VALID_SHA256 = '0123456789abcdef'.repeat(4);

describe('RepoIdSchema', () => {
	it('accepts a valid lowercase UUIDv7', () => {
		expect(v.parse(RepoIdSchema, VALID_UUID_V7)).toBe(VALID_UUID_V7);
	});

	it('normalizes an uppercase UUIDv7 to lowercase', () => {
		expect(v.parse(RepoIdSchema, VALID_UUID_V7.toUpperCase())).toBe(VALID_UUID_V7);
	});

	it('rejects a non-v7 UUID (UUIDv4)', () => {
		const uuidV4 = '019576a8-5b4c-4abc-8def-0123456789ab';
		expect(() => v.parse(RepoIdSchema, uuidV4)).toThrow();
	});

	it('rejects a UUIDv7 with an invalid RFC 9562 variant nibble', () => {
		const invalidVariant = '019576a8-5b4c-7abc-0def-0123456789ab';
		expect(() => v.parse(RepoIdSchema, invalidVariant)).toThrow();
	});

	it('rejects a malformed string', () => {
		expect(() => v.parse(RepoIdSchema, 'not-a-uuid')).toThrow();
	});
});

describe('CommitIdSchema', () => {
	it('accepts a 64-character lowercase SHA-256 hex digest', () => {
		expect(v.parse(CommitIdSchema, VALID_SHA256)).toBe(VALID_SHA256);
	});

	it('rejects uppercase hex characters', () => {
		expect(() => v.parse(CommitIdSchema, VALID_SHA256.toUpperCase())).toThrow();
	});

	it('rejects a digest shorter than 64 characters', () => {
		expect(() => v.parse(CommitIdSchema, VALID_SHA256.slice(0, 63))).toThrow();
	});

	it('rejects a digest longer than 64 characters', () => {
		expect(() => v.parse(CommitIdSchema, `${VALID_SHA256}a`)).toThrow();
	});

	it('rejects non-hex characters', () => {
		const nonHex = 'g'.repeat(64);
		expect(() => v.parse(CommitIdSchema, nonHex)).toThrow();
	});
});

describe('ObjectIdSchema', () => {
	it('accepts a 64-character lowercase SHA-256 hex digest', () => {
		expect(v.parse(ObjectIdSchema, VALID_SHA256)).toBe(VALID_SHA256);
	});

	it('rejects an invalid digest format', () => {
		expect(() => v.parse(ObjectIdSchema, VALID_SHA256.toUpperCase())).toThrow();
	});
});

describe('BlobIdSchema', () => {
	it('accepts a 64-character lowercase SHA-256 hex digest', () => {
		expect(v.parse(BlobIdSchema, VALID_SHA256)).toBe(VALID_SHA256);
	});

	it('rejects an invalid digest format', () => {
		expect(() => v.parse(BlobIdSchema, VALID_SHA256.toUpperCase())).toThrow();
	});
});
