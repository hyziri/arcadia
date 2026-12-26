import { describe, expect, it, vi } from 'vitest';
import * as v from 'valibot';

import { ValidationError } from '#lib/error';
import {
	BlobIdSchema,
	CommitIdSchema,
	generateUuidV7,
	ObjectIdSchema,
	RepoIdSchema
} from '#lib/model';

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

describe('generateUuidV7', () => {
	it('generates a lowercase RFC 9562 UUIDv7 accepted by RepoIdSchema using the current timestamp', () => {
		const before = Date.now();
		const id = generateUuidV7();
		const after = Date.now();

		const embeddedMs = Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
		expect(id).toBe(id.toLowerCase());
		expect(v.safeParse(RepoIdSchema, id).success).toBe(true);
		expect(embeddedMs).toBeGreaterThanOrEqual(before);
		expect(embeddedMs).toBeLessThanOrEqual(after);
	});

	it('encodes the RFC 9562 Appendix A.6 reference timestamp (1645557742000 -> 017f22e2-79b0-7...)', () => {
		const id = generateUuidV7(1_645_557_742_000);

		expect(id.startsWith('017f22e2-79b0-7')).toBe(true);
		expect(v.safeParse(RepoIdSchema, id).success).toBe(true);
	});

	it.each<{ label: string; timestampMs: number; expectedPrefix: string }>([
		{ label: 'epoch zero', timestampMs: 0, expectedPrefix: '00000000-0000-7' },
		{
			label: '32-bit overflow boundary',
			timestampMs: 0x1_0000_0000,
			expectedPrefix: '00010000-0000-7'
		},
		{
			label: 'max 48-bit timestamp',
			timestampMs: 0xffff_ffff_ffff,
			expectedPrefix: 'ffffffff-ffff-7'
		}
	])(
		'encodes 48-bit big-endian boundary timestamp ($label) accurately',
		({ timestampMs, expectedPrefix }) => {
			const id = generateUuidV7(timestampMs);

			expect(id.startsWith(expectedPrefix)).toBe(true);
			expect(v.safeParse(RepoIdSchema, id).success).toBe(true);
		}
	);

	it('sets version nibble 7 and RFC 9562 variant bits (0b10) across all-zero and all-0xff random bytes', () => {
		const spy = vi.spyOn(crypto, 'getRandomValues');

		try {
			spy.mockImplementationOnce((array) => {
				(array as Uint8Array).fill(0x00);
				return array;
			});
			expect(generateUuidV7(0)).toBe('00000000-0000-7000-8000-000000000000');

			spy.mockImplementationOnce((array) => {
				(array as Uint8Array).fill(0xff);
				return array;
			});
			expect(generateUuidV7(0)).toBe('00000000-0000-7fff-bfff-ffffffffffff');
		} finally {
			spy.mockRestore();
		}
	});

	it('sorts lexicographically in chronological order across distinct timestamps', () => {
		const t1 = generateUuidV7(1_700_000_000_000);
		const t2 = generateUuidV7(1_700_000_000_001);
		const t3 = generateUuidV7(1_700_000_100_000);

		expect([t3, t1, t2].sort()).toEqual([t1, t2, t3]);
	});

	it('produces distinct IDs on repeated calls within the same millisecond', () => {
		const fixedMs = 1_700_000_000_000;
		const ids = Array.from({ length: 100 }, () => generateUuidV7(fixedMs));

		expect(new Set(ids).size).toBe(100);
	});

	it.each<{ label: string; timestampMs: number }>([
		{ label: 'negative integer', timestampMs: -1 },
		{ label: 'negative float', timestampMs: -0.5 },
		{ label: 'positive float', timestampMs: 1.5 },
		{ label: 'NaN', timestampMs: Number.NaN },
		{ label: 'positive infinity', timestampMs: Number.POSITIVE_INFINITY },
		{ label: 'negative infinity', timestampMs: Number.NEGATIVE_INFINITY },
		{ label: 'exceeds 48-bit max', timestampMs: 0x1_0000_0000_0000 }
	])('throws ValidationError for invalid timestampMs ($label)', ({ timestampMs }) => {
		expect(() => generateUuidV7(timestampMs)).toThrow(ValidationError);
	});
});
