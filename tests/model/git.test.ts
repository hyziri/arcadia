import { describe, expect, it, vi } from 'vitest';
import * as v from 'valibot';

import {
	CommitSchema,
	GitBlobSchema,
	GitObjectSchema,
	MAX_BLOB_SIZE_BYTES,
	MAX_OBJECT_SIZE_BYTES,
	MAX_TREE_ENTRIES
} from '#lib/model';

import {
	makeBlob,
	makeBlobId,
	makeCommit,
	makeCommitId,
	makeJsonObject,
	makeTreeObject
} from '../common';

describe('CommitSchema', () => {
	it('accepts a root commit with null parentId', () => {
		const commit = makeCommit({ parentId: null });
		expect(v.parse(CommitSchema, commit)).toEqual(commit);
	});

	it('accepts a commit whose parentId differs from id', () => {
		const commit = makeCommit({ id: makeCommitId(1), parentId: makeCommitId(2) });
		expect(v.parse(CommitSchema, commit)).toEqual(commit);
	});

	it('rejects a self-referencing commit and forwards the issue to parentId', () => {
		const id = makeCommitId(1);
		const result = v.safeParse(CommitSchema, makeCommit({ id, parentId: id }));

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.issues[0].path?.map((s) => s.key)).toEqual(['parentId']);
			expect(result.issues[0].message).toMatch(
				/Commit cannot reference itself as its parent/
			);
		}
	});
});

describe('GitObjectSchema', () => {
	it('accepts a small JSON object without invoking TextEncoder', () => {
		const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode');
		try {
			const obj = makeJsonObject({ data: { name: 'test' } });
			expect(v.parse(GitObjectSchema, obj)).toEqual(obj);
			expect(encodeSpy).not.toHaveBeenCalled();
		} finally {
			encodeSpy.mockRestore();
		}
	});

	it('accepts a JSON object at the maximum byte size limit', () => {
		// Account for the 2 surrounding JSON quote characters in `"..."`
		const data = 'a'.repeat(MAX_OBJECT_SIZE_BYTES - 2);
		const obj = makeJsonObject({ data });
		expect(v.parse(GitObjectSchema, obj)).toEqual(obj);
	});

	it('rejects a JSON object exceeding the maximum byte size limit without invoking TextEncoder', () => {
		const encodeSpy = vi.spyOn(TextEncoder.prototype, 'encode');
		try {
			const data = 'a'.repeat(MAX_OBJECT_SIZE_BYTES - 1);
			const result = v.safeParse(GitObjectSchema, makeJsonObject({ data }));

			expect(result.success).toBe(false);
			if (!result.success) {
				expect(result.issues[0].path?.map((s) => s.key)).toEqual(['data']);
			}
			expect(encodeSpy).not.toHaveBeenCalled();
		} finally {
			encodeSpy.mockRestore();
		}
	});

	it('measures JSON size in UTF-8 bytes rather than UTF-16 code units', () => {
		// U+1F600 is 2 UTF-16 code units (`length === 2`) but 4 UTF-8 bytes.
		const emojiCount = Math.floor(MAX_OBJECT_SIZE_BYTES / 4);
		const data = '😀'.repeat(emojiCount);
		const result = v.safeParse(GitObjectSchema, makeJsonObject({ data }));

		expect(result.success).toBe(false);
	});

	it('rejects non-JSON-serializable data (circular references, BigInt, undefined)', () => {
		const circular: Record<string, unknown> = {};
		circular.self = circular;

		expect(v.safeParse(GitObjectSchema, makeJsonObject({ data: circular })).success).toBe(
			false
		);
		expect(v.safeParse(GitObjectSchema, makeJsonObject({ data: 1n })).success).toBe(false);
		expect(v.safeParse(GitObjectSchema, makeJsonObject({ data: undefined })).success).toBe(
			false
		);
	});

	it('accepts a tree object at the maximum entry count limit', () => {
		const entry = { kind: 'blob' as const, id: makeBlobId(1) };
		const entries: Record<string, typeof entry> = {};
		for (let i = 0; i < MAX_TREE_ENTRIES; i++) {
			entries[`k${i}`] = entry;
		}
		const obj = makeTreeObject({ entries });
		expect(v.parse(GitObjectSchema, obj)).toEqual(obj);
	});

	it('rejects a tree object exceeding the maximum entry count limit', () => {
		const entry = { kind: 'blob' as const, id: makeBlobId(1) };
		const entries: Record<string, typeof entry> = {};
		for (let i = 0; i < MAX_TREE_ENTRIES + 1; i++) {
			entries[`k${i}`] = entry;
		}

		const result = v.safeParse(GitObjectSchema, makeTreeObject({ entries }));

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.issues[0].path?.map((s) => s.key)).toEqual(['entries']);
		}
	});
});

describe('GitBlobSchema', () => {
	it('accepts a blob at the maximum byte size limit', () => {
		const data = new Uint8Array(MAX_BLOB_SIZE_BYTES);
		const blob = makeBlob({ data, size: data.byteLength });
		expect(v.safeParse(GitBlobSchema, blob).success).toBe(true);
	});

	it('rejects a blob exceeding the maximum byte size limit', () => {
		const data = new Uint8Array(MAX_BLOB_SIZE_BYTES + 1);
		const result = v.safeParse(GitBlobSchema, makeBlob({ data, size: data.byteLength }));

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.issues[0].path?.map((s) => s.key)).toEqual(['data']);
		}
	});
});
