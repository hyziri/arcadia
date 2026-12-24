import { describe, expect, it, vi } from 'vitest';

import * as v from 'valibot';

import { prepareCommit } from '#lib/service';
import { CryptoError, ValidationError } from '#lib/error';
import {
	BlobIdSchema,
	CommitIdSchema,
	MAX_OBJECT_SIZE_BYTES,
	ObjectIdSchema,
	type GitJsonObject,
	type GitTreeObject
} from '#lib/model';

import {
	makeBlobId,
	makeBlobInput,
	makeCommitInput,
	makeJsonObjectInput,
	makeObjectId,
	makeTreeObjectInput
} from '../../common';

describe('prepareCommit', () => {
	// prepareCommit()
	it('hashes a root commit with empty objects and blobs into a CommitInput', async () => {
		const commit = makeCommitInput({ parentId: null });

		const input = await prepareCommit(commit);

		expect(v.safeParse(CommitIdSchema, input.commit.id).success).toBe(true);
		expect(input.commit).toEqual({ ...commit, id: input.commit.id });
		expect(input.objects).toEqual([]);
		expect(input.blobs).toEqual([]);
	});

	it('hashes commit, objects, and blobs concurrently into a CommitInput', async () => {
		const commit = makeCommitInput({ parentId: null });
		const tree = makeTreeObjectInput();
		const json = makeJsonObjectInput();
		const blob = makeBlobInput();

		let inFlight = 0;
		let maxInFlight = 0;
		const originalDigest = crypto.subtle.digest.bind(crypto.subtle);
		const digestSpy = vi
			.spyOn(crypto.subtle, 'digest')
			.mockImplementation(async (algorithm, data) => {
				inFlight += 1;
				maxInFlight = Math.max(maxInFlight, inFlight);
				try {
					return await originalDigest(algorithm, data);
				} finally {
					inFlight -= 1;
				}
			});

		try {
			const input = await prepareCommit(commit, [tree, json], [blob]);

			expect(maxInFlight).toBe(3);
			expect(v.safeParse(CommitIdSchema, input.commit.id).success).toBe(true);
			expect(input.objects).toHaveLength(2);
			expect(v.safeParse(ObjectIdSchema, input.objects[0]?.id).success).toBe(true);
			expect(v.safeParse(ObjectIdSchema, input.objects[1]?.id).success).toBe(true);
			expect(input.blobs).toHaveLength(1);
			expect(v.safeParse(BlobIdSchema, input.blobs[0]?.id).success).toBe(true);
		} finally {
			digestSpy.mockRestore();
		}
	});

	it('produces identical IDs for identical commit, object, and blob inputs', async () => {
		const commit = makeCommitInput({ parentId: null });
		const tree = makeTreeObjectInput({
			entries: { 'meta.json': { kind: 'object', id: makeObjectId(1) } }
		});
		const json = makeJsonObjectInput({ data: { name: 'Alice', level: 1 } });
		const blob = makeBlobInput({ data: new Uint8Array([10, 20, 30]) });

		const first = await prepareCommit(commit, [tree, json], [blob]);
		const second = await prepareCommit(commit, [tree, json], [blob]);

		expect(first.commit.id).toBe(second.commit.id);
		expect(first.objects[0]?.id).toBe(second.objects[0]?.id);
		expect(first.objects[1]?.id).toBe(second.objects[1]?.id);
		expect(first.blobs[0]?.id).toBe(second.blobs[0]?.id);
	});

	it('freezes the returned CommitInput, arrays, and top-level records', async () => {
		const commit = makeCommitInput({ parentId: null });
		const tree = makeTreeObjectInput();
		const json = makeJsonObjectInput();
		const blob = makeBlobInput();

		const input = await prepareCommit(commit, [tree, json], [blob]);

		expect(Object.isFrozen(input)).toBe(true);
		expect(Object.isFrozen(input.objects)).toBe(true);
		expect(Object.isFrozen(input.blobs)).toBe(true);
		expect(Object.isFrozen(input.commit)).toBe(true);
		expect(Object.isFrozen(input.objects[0])).toBe(true);
		expect(Object.isFrozen(input.objects[1])).toBe(true);
		expect(Object.isFrozen(input.blobs[0])).toBe(true);
	});

	// prepareTreeObject()
	it('hashes a tree object with entries into a Prepared GitTreeObject', async () => {
		const commit = makeCommitInput();
		const entries = {
			'avatar.png': { kind: 'blob' as const, id: makeBlobId(1) },
			'character.json': { kind: 'object' as const, id: makeObjectId(2) }
		};
		const tree = makeTreeObjectInput({ entries });

		const input = await prepareCommit(commit, [tree]);
		const prepared = input.objects[0];

		expect(prepared?.type).toBe('tree');
		expect(v.safeParse(ObjectIdSchema, prepared?.id).success).toBe(true);
		if (prepared?.type === 'tree') {
			expect(prepared.entries).toEqual(entries);
		}
	});

	it('produces identical tree object IDs regardless of entry key insertion order', async () => {
		const commit = makeCommitInput();
		const firstEntry = { kind: 'object' as const, id: makeObjectId(1) };
		const secondEntry = { kind: 'blob' as const, id: makeBlobId(2) };
		const treeA = makeTreeObjectInput({ entries: { a: firstEntry, b: secondEntry } });
		const treeB = makeTreeObjectInput({ entries: { b: secondEntry, a: firstEntry } });

		const [resultA, resultB] = await Promise.all([
			prepareCommit(commit, [treeA]),
			prepareCommit(commit, [treeB])
		]);

		expect(resultA.objects[0]?.id).toBe(resultB.objects[0]?.id);
	});

	it('freezes tree entries and nested entry records', async () => {
		const commit = makeCommitInput();
		const tree = makeTreeObjectInput({
			entries: { 'data.json': { kind: 'object' as const, id: makeObjectId(1) } }
		});

		const input = await prepareCommit(commit, [tree]);
		const prepared = input.objects[0];

		expect(prepared?.type).toBe('tree');
		if (prepared?.type === 'tree') {
			expect(Object.isFrozen(prepared.entries)).toBe(true);
			expect(Object.isFrozen(prepared.entries['data.json'])).toBe(true);
		}
	});

	// prepareJsonObject()
	it('hashes a json object into a Prepared GitJsonObject', async () => {
		const commit = makeCommitInput();
		const data = { name: 'Aria', tags: ['mage', 'wanderer'] };
		const json = makeJsonObjectInput({ data });

		const input = await prepareCommit(commit, [json]);
		const prepared = input.objects[0];

		expect(prepared?.type).toBe('json');
		expect(v.safeParse(ObjectIdSchema, prepared?.id).success).toBe(true);
		if (prepared?.type === 'json') {
			expect(prepared.data).toEqual(data);
		}
	});

	it('produces identical json object IDs regardless of object key insertion order', async () => {
		const commit = makeCommitInput();
		const jsonA = makeJsonObjectInput({ data: { a: 1, nested: { x: true, y: false } } });
		const jsonB = makeJsonObjectInput({ data: { nested: { y: false, x: true }, a: 1 } });

		const [resultA, resultB] = await Promise.all([
			prepareCommit(commit, [jsonA]),
			prepareCommit(commit, [jsonB])
		]);

		expect(resultA.objects[0]?.id).toBe(resultB.objects[0]?.id);
	});

	it('normalizes undefined object properties and sparse/undefined array items in json objects', async () => {
		const commit = makeCommitInput();
		const sparse = new Array<unknown>(3);
		sparse[0] = 'first';
		sparse[2] = 'last';
		const unnormalized = makeJsonObjectInput({
			data: { keep: 1, omit: undefined, list: sparse, withUndefined: [1, undefined, 2] }
		});
		const normalized = makeJsonObjectInput({
			data: { keep: 1, list: ['first', null, 'last'], withUndefined: [1, null, 2] }
		});

		const [resultA, resultB] = await Promise.all([
			prepareCommit(commit, [unnormalized]),
			prepareCommit(commit, [normalized])
		]);

		expect(resultA.objects[0]?.id).toBe(resultB.objects[0]?.id);
		if (resultA.objects[0]?.type === 'json') {
			expect(resultA.objects[0].data).toEqual(normalized.data);
		}
	});

	it('clones and deep-freezes json object data against post-prepare mutation', async () => {
		const commit = makeCommitInput();
		const nested = { hp: 100 };
		const data = { stats: nested, items: ['sword'] };
		const json = makeJsonObjectInput({ data });

		const input = await prepareCommit(commit, [json]);
		nested.hp = 0;
		data.items.push('shield');

		const prepared = input.objects[0];
		expect(prepared?.type).toBe('json');
		if (prepared?.type === 'json') {
			expect(prepared.data).toEqual({ stats: { hp: 100 }, items: ['sword'] });
			const preparedData = prepared.data as {
				stats: Record<string, unknown>;
				items: unknown[];
			};
			expect(Object.isFrozen(preparedData)).toBe(true);
			expect(Object.isFrozen(preparedData.stats)).toBe(true);
			expect(Object.isFrozen(preparedData.items)).toBe(true);
		}
	});

	// prepareBlob()
	it('hashes a binary blob into a Prepared GitBlob', async () => {
		const commit = makeCommitInput();
		const blob = makeBlobInput({
			mimeType: 'image/png',
			data: new Uint8Array([137, 80, 78, 71])
		});

		const input = await prepareCommit(commit, [], [blob]);
		const prepared = input.blobs[0];

		expect(v.safeParse(BlobIdSchema, prepared?.id).success).toBe(true);
		expect(prepared?.mimeType).toBe('image/png');
		expect(prepared?.data).toEqual(new Uint8Array([137, 80, 78, 71]));
	});

	it('produces distinct blob IDs across the mimeType and data boundary', async () => {
		const commit = makeCommitInput();
		const encoder = new TextEncoder();
		const blobA = makeBlobInput({ mimeType: 'text/plain', data: encoder.encode('abc') });
		const blobB = makeBlobInput({ mimeType: 'text/plaina', data: encoder.encode('bc') });

		const [resultA, resultB] = await Promise.all([
			prepareCommit(commit, [], [blobA]),
			prepareCommit(commit, [], [blobB])
		]);

		expect(resultA.blobs[0]?.id).not.toBe(resultB.blobs[0]?.id);
	});

	it('copies blob data buffers to isolate them from post-prepare caller mutation', async () => {
		const commit = makeCommitInput();
		const bytes = new Uint8Array([1, 2, 3, 4]);
		const blob = makeBlobInput({ data: bytes });

		const input = await prepareCommit(commit, [], [blob]);
		bytes[0] = 99;

		expect(input.blobs[0]?.data).toEqual(new Uint8Array([1, 2, 3, 4]));
	});

	// prepareCommit()
	it.each([
		{
			label: 'a non-finite number',
			value: Number.NaN,
			expectedCause: 'Non-finite number is not valid JSON'
		},
		{
			label: 'an unsupported JS value type',
			value: 1n,
			expectedCause: 'Unsupported JSON value type: bigint'
		},
		{
			label: 'a circular reference',
			value: (() => {
				const circular: Record<string, unknown> = {};
				circular.self = circular;
				return circular;
			})(),
			expectedCause: 'Circular reference in JSON value'
		},
		{
			label: 'a non-plain object',
			value: new Map(),
			expectedCause: 'Unsupported non-plain object in JSON value'
		}
	])('throws ValidationError when commit contains $label', async ({ value, expectedCause }) => {
		const commit = makeCommitInput({ message: value as unknown as string });

		try {
			await prepareCommit(commit);
			expect.unreachable();
		} catch (error) {
			expect(error).toBeInstanceOf(ValidationError);
			expect((error as Error).message).toBe('Commit record is not JSON-serializable');
			expect((error as Error).cause).toBeInstanceOf(TypeError);
			expect(((error as Error).cause as TypeError).message).toBe(expectedCause);
		}
	});

	it('throws ValidationError when commit payload fails CommitSchema validation', async () => {
		const commit = makeCommitInput({ createdAt: -1 });

		try {
			await prepareCommit(commit);
			expect.unreachable();
		} catch (error) {
			expect(error).toBeInstanceOf(ValidationError);
			expect((error as Error).message).toBe('Invalid commit record');
			expect(Array.isArray((error as Error).cause)).toBe(true);
		}
	});

	// prepareObject()
	it('propagates ValidationError when an object has an unsupported type', async () => {
		const commit = makeCommitInput();
		const invalidObject = { type: 'unknown', data: {} } as unknown as
			Omit<GitTreeObject, 'id'> | Omit<GitJsonObject, 'id'>;

		try {
			await prepareCommit(commit, [invalidObject]);
			expect.unreachable();
		} catch (error) {
			expect(error).toBeInstanceOf(ValidationError);
			expect((error as Error).message).toBe('Unsupported object type: unknown');
		}
	});

	// prepareTreeObject()
	it('propagates ValidationError when a tree object fails canonical JSON serialization', async () => {
		const commit = makeCommitInput();
		const invalidTree = makeTreeObjectInput({
			entries: {
				bad: new Map() as unknown as { kind: 'object'; id: ReturnType<typeof makeObjectId> }
			}
		});

		try {
			await prepareCommit(commit, [invalidTree]);
			expect.unreachable();
		} catch (error) {
			expect(error).toBeInstanceOf(ValidationError);
			expect((error as Error).message).toBe('Tree object is not JSON-serializable');
			expect((error as Error).cause).toBeInstanceOf(TypeError);
		}
	});

	it('propagates ValidationError when a tree object fails GitTreeObjectSchema validation', async () => {
		const commit = makeCommitInput();
		const invalidTree = makeTreeObjectInput({
			entries: { '': { kind: 'object', id: makeObjectId(1) } }
		});

		try {
			await prepareCommit(commit, [invalidTree]);
			expect.unreachable();
		} catch (error) {
			expect(error).toBeInstanceOf(ValidationError);
			expect((error as Error).message).toBe('Invalid tree object record');
			expect(Array.isArray((error as Error).cause)).toBe(true);
		}
	});

	// prepareJsonObject()
	it('propagates ValidationError when a json object fails canonical JSON serialization', async () => {
		const commit = makeCommitInput();
		const invalidJson = makeJsonObjectInput({ data: { count: Number.POSITIVE_INFINITY } });

		try {
			await prepareCommit(commit, [invalidJson]);
			expect.unreachable();
		} catch (error) {
			expect(error).toBeInstanceOf(ValidationError);
			expect((error as Error).message).toBe('JSON object is not JSON-serializable');
			expect((error as Error).cause).toBeInstanceOf(TypeError);
		}
	});

	it('propagates ValidationError when a json object fails GitJsonObjectSchema validation', async () => {
		const commit = makeCommitInput();
		const oversized = makeJsonObjectInput({ data: 'a'.repeat(MAX_OBJECT_SIZE_BYTES + 1) });

		try {
			await prepareCommit(commit, [oversized]);
			expect.unreachable();
		} catch (error) {
			expect(error).toBeInstanceOf(ValidationError);
			expect((error as Error).message).toBe('Invalid JSON object record');
			expect(Array.isArray((error as Error).cause)).toBe(true);
		}
	});

	// prepareBlob()
	it('propagates ValidationError when blob data is not a Uint8Array', async () => {
		const commit = makeCommitInput();
		const invalidBlob = makeBlobInput({ data: null as unknown as Uint8Array<ArrayBuffer> });

		try {
			await prepareCommit(commit, [], [invalidBlob]);
			expect.unreachable();
		} catch (error) {
			expect(error).toBeInstanceOf(ValidationError);
			expect((error as Error).message).toBe('Invalid blob data: expected Uint8Array');
		}
	});

	it('propagates ValidationError when a blob fails GitBlobSchema validation (including null bytes in mimeType)', async () => {
		const commit = makeCommitInput();
		const invalidBlob = makeBlobInput({ mimeType: 'text/plain\0exe' });

		try {
			await prepareCommit(commit, [], [invalidBlob]);
			expect.unreachable();
		} catch (error) {
			expect(error).toBeInstanceOf(ValidationError);
			expect((error as Error).message).toBe('Invalid blob record');
			expect(Array.isArray((error as Error).cause)).toBe(true);
		}
	});

	// sha256()
	it('propagates CryptoError when Web Crypto API is unavailable', async () => {
		const commit = makeCommitInput();
		vi.stubGlobal('crypto', { ...globalThis.crypto, subtle: undefined });

		try {
			await prepareCommit(commit);
			expect.unreachable();
		} catch (error) {
			expect(error).toBeInstanceOf(CryptoError);
			expect((error as Error).message).toBe('Web Crypto API is unavailable in this context');
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('propagates CryptoError when crypto.subtle.digest rejects', async () => {
		const commit = makeCommitInput();
		const digestError = new DOMException('Digest failed', 'OperationError');
		const digestSpy = vi.spyOn(crypto.subtle, 'digest').mockRejectedValueOnce(digestError);

		try {
			await prepareCommit(commit);
			expect.unreachable();
		} catch (error) {
			expect(error).toBeInstanceOf(CryptoError);
			expect((error as Error).message).toBe('Failed to compute SHA-256 digest');
			expect((error as Error).cause).toBe(digestError);
		} finally {
			digestSpy.mockRestore();
		}
	});
});
