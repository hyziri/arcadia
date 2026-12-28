import { describe, expect, it, vi } from 'vitest';

import * as v from 'valibot';

import { prepareBlobs, prepareCommit, prepareObjects, type Prepared } from '#lib/service';
import { CryptoError, ValidationError } from '#lib/error';
import {
	BlobIdSchema,
	CommitIdSchema,
	MAX_OBJECT_SIZE_BYTES,
	ObjectIdSchema,
	type GitBlob,
	type GitJsonObject,
	type GitObject,
	type GitTreeObject,
	type Timestamp
} from '#lib/model';

import {
	makeBlob,
	makeBlobId,
	makeBlobInput,
	makeCommitInput,
	makeJsonObjectInput,
	makeObjectId,
	makeTreeObject,
	makeTreeObjectInput
} from '../../common';

describe('prepareObjects', () => {
	it('hashes tree and json objects concurrently into Prepared GitObjects', async () => {
		const tree = makeTreeObjectInput();
		const json = makeJsonObjectInput();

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
			const prepared = await prepareObjects([tree, json]);

			expect(maxInFlight).toBe(2);
			expect(prepared).toHaveLength(2);
			expect(v.safeParse(ObjectIdSchema, prepared[0]?.id).success).toBe(true);
			expect(v.safeParse(ObjectIdSchema, prepared[1]?.id).success).toBe(true);
			expect(Object.isFrozen(prepared[0])).toBe(true);
			expect(Object.isFrozen(prepared[1])).toBe(true);
		} finally {
			digestSpy.mockRestore();
		}
	});

	it('hashes a tree object with entries into a Prepared GitTreeObject', async () => {
		const entries = {
			'avatar.png': { kind: 'blob' as const, id: makeBlobId(1) },
			'character.json': { kind: 'object' as const, id: makeObjectId(2) }
		};
		const tree = makeTreeObjectInput({ entries });

		const [prepared] = await prepareObjects([tree]);

		expect(prepared?.type).toBe('tree');
		expect(v.safeParse(ObjectIdSchema, prepared?.id).success).toBe(true);
		if (prepared?.type === 'tree') {
			expect(prepared.entries).toEqual(entries);
		}
	});

	it('produces identical tree object IDs regardless of entry key insertion order', async () => {
		const firstEntry = { kind: 'object' as const, id: makeObjectId(1) };
		const secondEntry = { kind: 'blob' as const, id: makeBlobId(2) };
		const treeA = makeTreeObjectInput({ entries: { a: firstEntry, b: secondEntry } });
		const treeB = makeTreeObjectInput({ entries: { b: secondEntry, a: firstEntry } });

		const [[resultA], [resultB]] = await Promise.all([
			prepareObjects([treeA]),
			prepareObjects([treeB])
		]);

		expect(resultA?.id).toBe(resultB?.id);
	});

	it('strips extra properties from tree entries before hashing so IDs match clean entries', async () => {
		const cleanEntry = { kind: 'object' as const, id: makeObjectId(1) };
		const extraEntry = { ...cleanEntry, extra: 'ignored' } as typeof cleanEntry;
		const cleanTree = makeTreeObjectInput({ entries: { 'data.json': cleanEntry } });
		const extraTree = makeTreeObjectInput({ entries: { 'data.json': extraEntry } });

		const [[cleanPrepared], [extraPrepared]] = await Promise.all([
			prepareObjects([cleanTree]),
			prepareObjects([extraTree])
		]);

		expect(extraPrepared?.id).toBe(cleanPrepared?.id);
		expect(extraPrepared).toEqual(cleanPrepared);
	});

	it('freezes tree entries and nested entry records', async () => {
		const tree = makeTreeObjectInput({
			entries: { 'data.json': { kind: 'object' as const, id: makeObjectId(1) } }
		});

		const [prepared] = await prepareObjects([tree]);

		expect(prepared?.type).toBe('tree');
		if (prepared?.type === 'tree') {
			expect(Object.isFrozen(prepared.entries)).toBe(true);
			expect(Object.isFrozen(prepared.entries['data.json'])).toBe(true);
		}
	});

	it('hashes a json object into a Prepared GitJsonObject', async () => {
		const data = { name: 'Aria', tags: ['mage', 'wanderer'] };
		const json = makeJsonObjectInput({ data });

		const [prepared] = await prepareObjects([json]);

		expect(prepared?.type).toBe('json');
		expect(v.safeParse(ObjectIdSchema, prepared?.id).success).toBe(true);
		if (prepared?.type === 'json') {
			expect(prepared.data).toEqual(data);
		}
	});

	it('produces identical json object IDs regardless of object key insertion order', async () => {
		const jsonA = makeJsonObjectInput({ data: { a: 1, nested: { x: true, y: false } } });
		const jsonB = makeJsonObjectInput({ data: { nested: { y: false, x: true }, a: 1 } });

		const [[resultA], [resultB]] = await Promise.all([
			prepareObjects([jsonA]),
			prepareObjects([jsonB])
		]);

		expect(resultA?.id).toBe(resultB?.id);
	});

	it('strips extra top-level properties from json objects before hashing', async () => {
		const cleanJson = makeJsonObjectInput({ data: { name: 'Aria' } });
		const extraJson = { ...cleanJson, extra: 'ignored' } as typeof cleanJson;

		const [[cleanPrepared], [extraPrepared]] = await Promise.all([
			prepareObjects([cleanJson]),
			prepareObjects([extraJson])
		]);

		expect(extraPrepared?.id).toBe(cleanPrepared?.id);
		expect(extraPrepared).toEqual(cleanPrepared);
	});

	it('normalizes undefined object properties and sparse/undefined array items in json objects', async () => {
		const sparse = new Array<unknown>(3);
		sparse[0] = 'first';
		sparse[2] = 'last';
		const unnormalized = makeJsonObjectInput({
			data: { keep: 1, omit: undefined, list: sparse, withUndefined: [1, undefined, 2] }
		});
		const normalized = makeJsonObjectInput({
			data: { keep: 1, list: ['first', null, 'last'], withUndefined: [1, null, 2] }
		});

		const [[resultA], [resultB]] = await Promise.all([
			prepareObjects([unnormalized]),
			prepareObjects([normalized])
		]);

		expect(resultA?.id).toBe(resultB?.id);
		if (resultA?.type === 'json') {
			expect(resultA.data).toEqual(normalized.data);
		}
	});

	it('clones and deep-freezes json object data against post-prepare mutation', async () => {
		const nested = { hp: 100 };
		const data = { stats: nested, items: ['sword'] };
		const json = makeJsonObjectInput({ data });

		const [prepared] = await prepareObjects([json]);
		nested.hp = 0;
		data.items.push('shield');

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

	it('propagates ValidationError when an object has an unsupported type', async () => {
		const invalidObject = { type: 'unknown', data: {} } as unknown as
			Omit<GitTreeObject, 'id'> | Omit<GitJsonObject, 'id'>;

		const rejection = prepareObjects([invalidObject]);

		await expect(rejection).rejects.toThrow(ValidationError);
		await expect(rejection).rejects.toThrow('Unsupported object type: unknown');
	});

	it('propagates ValidationError when a tree object fails canonical JSON serialization', async () => {
		const invalidTree = makeTreeObjectInput({
			entries: {
				bad: new Map() as unknown as { kind: 'object'; id: ReturnType<typeof makeObjectId> }
			}
		});

		const error = await prepareObjects([invalidTree]).catch((err: unknown) => err);

		expect(error).toBeInstanceOf(ValidationError);
		expect((error as Error).message).toBe('Tree object is not JSON-serializable');
		expect((error as Error).cause).toBeInstanceOf(TypeError);
	});

	it('propagates ValidationError when a tree object fails GitTreeObjectSchema validation', async () => {
		const invalidTree = makeTreeObjectInput({
			entries: { '': { kind: 'object', id: makeObjectId(1) } }
		});

		const error = await prepareObjects([invalidTree]).catch((err: unknown) => err);

		expect(error).toBeInstanceOf(ValidationError);
		expect((error as Error).message).toBe('Invalid tree object record');
		expect(Array.isArray((error as Error).cause)).toBe(true);
	});

	it('propagates ValidationError when a json object fails canonical JSON serialization', async () => {
		const invalidJson = makeJsonObjectInput({ data: { count: Number.POSITIVE_INFINITY } });

		const error = await prepareObjects([invalidJson]).catch((err: unknown) => err);

		expect(error).toBeInstanceOf(ValidationError);
		expect((error as Error).message).toBe('JSON object is not JSON-serializable');
		expect((error as Error).cause).toBeInstanceOf(TypeError);
	});

	it('propagates ValidationError when a json object fails GitJsonObjectSchema validation', async () => {
		const oversized = makeJsonObjectInput({ data: 'a'.repeat(MAX_OBJECT_SIZE_BYTES + 1) });

		const error = await prepareObjects([oversized]).catch((err: unknown) => err);

		expect(error).toBeInstanceOf(ValidationError);
		expect((error as Error).message).toBe('Invalid JSON object record');
		expect(Array.isArray((error as Error).cause)).toBe(true);
	});
});

describe('prepareBlobs', () => {
	it('hashes blobs concurrently into Prepared GitBlobs', async () => {
		const blobA = makeBlobInput({ data: new Uint8Array([1, 2]) });
		const blobB = makeBlobInput({ data: new Uint8Array([3, 4]) });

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
			const prepared = await prepareBlobs([blobA, blobB]);

			expect(maxInFlight).toBe(2);
			expect(prepared).toHaveLength(2);
			expect(v.safeParse(BlobIdSchema, prepared[0]?.id).success).toBe(true);
			expect(v.safeParse(BlobIdSchema, prepared[1]?.id).success).toBe(true);
			expect(Object.isFrozen(prepared[0])).toBe(true);
			expect(Object.isFrozen(prepared[1])).toBe(true);
		} finally {
			digestSpy.mockRestore();
		}
	});

	it('hashes a binary blob into a Prepared GitBlob', async () => {
		const blob = makeBlobInput({
			mimeType: 'image/png',
			data: new Uint8Array([137, 80, 78, 71])
		});

		const [prepared] = await prepareBlobs([blob]);

		expect(v.safeParse(BlobIdSchema, prepared?.id).success).toBe(true);
		expect(prepared?.mimeType).toBe('image/png');
		expect(prepared?.data).toEqual(new Uint8Array([137, 80, 78, 71]));
		expect(Object.isFrozen(prepared)).toBe(true);
	});

	it('produces distinct blob IDs across the mimeType and data boundary', async () => {
		const encoder = new TextEncoder();
		const blobA = makeBlobInput({ mimeType: 'text/plain', data: encoder.encode('abc') });
		const blobB = makeBlobInput({ mimeType: 'text/plaina', data: encoder.encode('bc') });

		const [[resultA], [resultB]] = await Promise.all([
			prepareBlobs([blobA]),
			prepareBlobs([blobB])
		]);

		expect(resultA?.id).not.toBe(resultB?.id);
	});

	it('copies blob data buffers to isolate them from post-prepare caller mutation', async () => {
		const bytes = new Uint8Array([1, 2, 3, 4]);
		const blob = makeBlobInput({ data: bytes });

		const [prepared] = await prepareBlobs([blob]);
		bytes[0] = 99;

		expect(prepared?.data).toEqual(new Uint8Array([1, 2, 3, 4]));
	});

	it('strips extra properties from blobs before hashing', async () => {
		const cleanBlob = makeBlobInput({ data: new Uint8Array([1, 2, 3]) });
		const extraBlob = { ...cleanBlob, extra: 'ignored' } as typeof cleanBlob;

		const [[cleanPrepared], [extraPrepared]] = await Promise.all([
			prepareBlobs([cleanBlob]),
			prepareBlobs([extraBlob])
		]);

		expect(extraPrepared?.id).toBe(cleanPrepared?.id);
		expect(extraPrepared).toEqual(cleanPrepared);
	});

	it('propagates ValidationError when blob data is not a Uint8Array', async () => {
		const invalidBlob = makeBlobInput({ data: null as unknown as Uint8Array<ArrayBuffer> });

		const rejection = prepareBlobs([invalidBlob]);

		await expect(rejection).rejects.toThrow(ValidationError);
		await expect(rejection).rejects.toThrow('Invalid blob data: expected Uint8Array');
	});

	it('propagates ValidationError when a blob fails GitBlobSchema validation (including null bytes in mimeType)', async () => {
		const invalidBlob = makeBlobInput({ mimeType: 'text/plain\0exe' });

		const error = await prepareBlobs([invalidBlob]).catch((err: unknown) => err);

		expect(error).toBeInstanceOf(ValidationError);
		expect((error as Error).message).toBe('Invalid blob record');
		expect(Array.isArray((error as Error).cause)).toBe(true);
	});
});

describe('prepareCommit', () => {
	it('hashes a root commit with empty objects and blobs into a CommitInput', async () => {
		const commit = makeCommitInput({ parentId: null });

		const input = await prepareCommit(commit);

		expect(v.safeParse(CommitIdSchema, input.commit.id).success).toBe(true);
		expect(input.commit).toEqual({ ...commit, id: input.commit.id });
		expect(input.objects).toEqual([]);
		expect(input.blobs).toEqual([]);
	});

	it('produces identical IDs for identical commit inputs', async () => {
		const commit = makeCommitInput({ parentId: null });
		const objects = await prepareObjects([
			makeTreeObjectInput({
				entries: { 'meta.json': { kind: 'object', id: makeObjectId(1) } }
			}),
			makeJsonObjectInput({ data: { name: 'Alice', level: 1 } })
		]);
		const blobs = await prepareBlobs([makeBlobInput({ data: new Uint8Array([10, 20, 30]) })]);

		const first = await prepareCommit(commit, objects, blobs);
		const second = await prepareCommit(commit, objects, blobs);

		expect(first.commit.id).toBe(second.commit.id);
		expect(first.objects[0]?.id).toBe(second.objects[0]?.id);
		expect(first.objects[1]?.id).toBe(second.objects[1]?.id);
		expect(first.blobs[0]?.id).toBe(second.blobs[0]?.id);
	});

	it('strips extra properties from commit payloads before hashing', async () => {
		const cleanCommit = makeCommitInput({ parentId: null });
		const extraCommit = { ...cleanCommit, extra: 'ignored' } as typeof cleanCommit;

		const [cleanInput, extraInput] = await Promise.all([
			prepareCommit(cleanCommit),
			prepareCommit(extraCommit)
		]);

		expect(extraInput.commit.id).toBe(cleanInput.commit.id);
		expect(extraInput.commit).toEqual(cleanInput.commit);
	});

	it('deduplicates prepared objects and blobs with identical IDs', async () => {
		const commit = makeCommitInput({ parentId: null });
		const [objA, objB] = await prepareObjects([
			makeJsonObjectInput({ data: { name: 'Alice' } }),
			makeJsonObjectInput({ data: { name: 'Alice' } })
		]);
		const [blobA, blobB] = await prepareBlobs([
			makeBlobInput({ data: new Uint8Array([1, 2, 3]) }),
			makeBlobInput({ data: new Uint8Array([1, 2, 3]) })
		]);

		const input = await prepareCommit(commit, [objA, objB], [blobA, blobB]);

		expect(input.objects).toHaveLength(1);
		expect(input.objects[0]?.id).toBe(objA.id);
		expect(input.blobs).toHaveLength(1);
		expect(input.blobs[0]?.id).toBe(blobA.id);
	});

	it('freezes the returned CommitInput, arrays, and commit record', async () => {
		const commit = makeCommitInput({ parentId: null });
		const objects = await prepareObjects([makeTreeObjectInput(), makeJsonObjectInput()]);
		const blobs = await prepareBlobs([makeBlobInput()]);

		const input = await prepareCommit(commit, objects, blobs);

		expect(Object.isFrozen(input)).toBe(true);
		expect(Object.isFrozen(input.objects)).toBe(true);
		expect(Object.isFrozen(input.blobs)).toBe(true);
		expect(Object.isFrozen(input.commit)).toBe(true);
		expect(Object.isFrozen(input.objects[0])).toBe(true);
		expect(Object.isFrozen(input.objects[1])).toBe(true);
		expect(Object.isFrozen(input.blobs[0])).toBe(true);
	});

	it('throws ValidationError when unprepared objects or blobs are passed to prepareCommit', async () => {
		const commit = makeCommitInput();
		const forgedObject = makeTreeObject() as unknown as Prepared<GitObject>;
		const forgedBlob = makeBlob() as unknown as Prepared<GitBlob>;

		await expect(prepareCommit(commit, [forgedObject])).rejects.toThrow(ValidationError);
		await expect(prepareCommit(commit, [], [forgedBlob])).rejects.toThrow(ValidationError);
	});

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

		const error = await prepareCommit(commit).catch((err: unknown) => err);

		expect(error).toBeInstanceOf(ValidationError);
		expect((error as Error).message).toBe('Commit record is not JSON-serializable');
		expect((error as Error).cause).toBeInstanceOf(TypeError);
		expect(((error as Error).cause as TypeError).message).toBe(expectedCause);
	});

	it('throws ValidationError when commit payload fails CommitSchema validation', async () => {
		const commit = makeCommitInput({ createdAt: -1 as unknown as Timestamp });

		const error = await prepareCommit(commit).catch((err: unknown) => err);

		expect(error).toBeInstanceOf(ValidationError);
		expect((error as Error).message).toBe('Invalid commit record');
		expect(Array.isArray((error as Error).cause)).toBe(true);
	});

	it('propagates CryptoError when Web Crypto API is unavailable', async () => {
		const commit = makeCommitInput();
		vi.stubGlobal('crypto', { ...globalThis.crypto, subtle: undefined });

		try {
			const rejection = prepareCommit(commit);
			await expect(rejection).rejects.toThrow(CryptoError);
			await expect(rejection).rejects.toThrow(
				'Web Crypto API is unavailable in this context'
			);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('propagates CryptoError when crypto.subtle.digest rejects', async () => {
		const commit = makeCommitInput();
		const digestError = new DOMException('Digest failed', 'OperationError');
		const digestSpy = vi.spyOn(crypto.subtle, 'digest').mockRejectedValueOnce(digestError);

		try {
			const rejection = prepareCommit(commit);
			await expect(rejection).rejects.toThrow(CryptoError);
			await expect(rejection).rejects.toMatchObject({
				message: 'Failed to compute SHA-256 digest',
				cause: digestError
			});
		} finally {
			digestSpy.mockRestore();
		}
	});
});
