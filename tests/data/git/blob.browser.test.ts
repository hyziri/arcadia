import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BlobRepository } from '#lib/data';
import type { GitBlob } from '#lib/model';
import { DbStore, withTransaction, type Database } from '#lib/db';
import {
	AppError,
	CorruptRecordError,
	DatabaseError,
	TransactionError,
	ValidationError
} from '#lib/error';

import { createTestDb, DEFAULT_BLOB_ID, makeBlob, makeBlobId, type TestDb } from '../../common';

let testDb: TestDb;
let db: Database;
let blobs: BlobRepository;

describe('BlobRepository', () => {
	beforeEach(async () => {
		testDb = await createTestDb('blob');
		db = testDb.db;
		blobs = new BlobRepository(db);
	});

	afterEach(async () => {
		await testDb.cleanup();
	});

	describe('create', () => {
		it('persists and returns a valid blob record', async () => {
			const blob = makeBlob();

			await expect(blobs.create(blob)).resolves.toEqual(blob);
			await expect(db.get(DbStore.Blobs, blob.id)).resolves.toEqual(blob);
		});

		it('returns existing blob without overwriting on duplicate blob ID', async () => {
			const existing = makeBlob();
			const duplicate = makeBlob({ id: existing.id });
			await db.add(DbStore.Blobs, existing);

			await expect(blobs.create(duplicate)).resolves.toEqual(existing);
			await expect(db.get(DbStore.Blobs, existing.id)).resolves.toEqual(existing);
		});

		it('participates in a caller-owned readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const blob = makeBlob();

			await expect(
				withTransaction(db, DbStore.Blobs, 'readwrite', null, async (tx) => {
					await blobs.create(blob, tx);
					throw new AbortError('rollback');
				})
			).rejects.toThrow(AbortError);
			await expect(db.get(DbStore.Blobs, blob.id)).resolves.toBeUndefined();
		});

		it('throws ValidationError for invalid blob input without writing', async () => {
			const invalid = makeBlob({ mimeType: '' });

			await expect(blobs.create(invalid)).rejects.toThrow(ValidationError);
			await expect(db.get(DbStore.Blobs, invalid.id)).resolves.toBeUndefined();
		});

		it('throws CorruptRecordError when a duplicate exists and the stored record fails schema validation', async () => {
			const corrupt = makeBlob({ mimeType: '' });
			const duplicate = makeBlob({ id: corrupt.id });
			await db.add(DbStore.Blobs, corrupt);

			const rejection = blobs.create(duplicate);

			await expect(rejection).rejects.toThrow(CorruptRecordError);
		});

		it.each<{ label: string; override: Partial<GitBlob> }>([
			{ label: 'different size', override: { data: new Uint8Array([1, 2, 3]) } },
			{
				label: 'different bytes of same length',
				override: { data: new Uint8Array([1, 2, 3, 9]) }
			},
			{ label: 'different mimeType', override: { mimeType: 'image/png' } }
		])('throws DatabaseError when blob with same ID has $label', async ({ override }) => {
			const existing = makeBlob({ data: new Uint8Array([1, 2, 3, 4]) });
			const duplicate = makeBlob({ id: existing.id, ...override });
			await db.add(DbStore.Blobs, existing);

			const rejection = blobs.create(duplicate);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/already exists with different data/);
		});

		it('throws TransactionError when supplied a readonly transaction', async () => {
			const blob = makeBlob();

			const rejection = withTransaction(db, DbStore.Blobs, 'readonly', null, (tx) =>
				blobs.create(blob, tx as unknown as Parameters<BlobRepository['create']>[1])
			);

			await expect(rejection).rejects.toThrow(TransactionError);
			await expect(db.get(DbStore.Blobs, blob.id)).resolves.toBeUndefined();
		});
	});

	describe('createMany', () => {
		it('persists multiple valid blobs and returns a map keyed by ID', async () => {
			const first = makeBlob({ id: makeBlobId(1), data: new Uint8Array([1, 2]) });
			const second = makeBlob({ id: makeBlobId(2), data: new Uint8Array([3, 4]) });

			await expect(blobs.createMany([first, second])).resolves.toEqual(
				new Map([
					[first.id, first],
					[second.id, second]
				])
			);
			await expect(db.get(DbStore.Blobs, first.id)).resolves.toEqual(first);
			await expect(db.get(DbStore.Blobs, second.id)).resolves.toEqual(second);
		});

		it('returns an empty map when given an empty array', async () => {
			await expect(blobs.createMany([])).resolves.toEqual(new Map());
		});

		it('returns existing matching blobs without overwriting and deduplicates in-batch duplicates', async () => {
			const existing = makeBlob({ id: makeBlobId(1), data: new Uint8Array([1, 2]) });
			const created = makeBlob({ id: makeBlobId(2), data: new Uint8Array([3, 4]) });
			await db.add(DbStore.Blobs, existing);

			await expect(blobs.createMany([existing, { ...existing }, created])).resolves.toEqual(
				new Map([
					[existing.id, existing],
					[created.id, created]
				])
			);
			await expect(db.get(DbStore.Blobs, created.id)).resolves.toEqual(created);
		});

		it('participates in a caller-owned readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const first = makeBlob({ id: makeBlobId(1) });
			const second = makeBlob({ id: makeBlobId(2) });

			await expect(
				withTransaction(db, DbStore.Blobs, 'readwrite', null, async (tx) => {
					await blobs.createMany([first, second], tx);
					throw new AbortError('rollback');
				})
			).rejects.toThrow(AbortError);
			await expect(db.get(DbStore.Blobs, first.id)).resolves.toBeUndefined();
			await expect(db.get(DbStore.Blobs, second.id)).resolves.toBeUndefined();
		});

		it('throws ValidationError when any blob fails schema validation without writing', async () => {
			const valid = makeBlob({ id: makeBlobId(1) });
			const invalid = makeBlob({ id: makeBlobId(2), mimeType: '' });

			const rejection = blobs.createMany([valid, invalid]);
			await expect(rejection).rejects.toThrow(ValidationError);
			await expect(rejection).rejects.toThrow(/Invalid blob record/);
			await expect(db.get(DbStore.Blobs, valid.id)).resolves.toBeUndefined();
		});

		it('throws ValidationError when duplicate IDs in batch have different data', async () => {
			const first = makeBlob({ id: makeBlobId(1), data: new Uint8Array([1, 2]) });
			const conflicting = makeBlob({ id: makeBlobId(1), data: new Uint8Array([3, 4]) });

			const rejection = blobs.createMany([first, conflicting]);
			await expect(rejection).rejects.toThrow(ValidationError);
			await expect(rejection).rejects.toThrow(/Duplicate blob.*in batch has different data/);
			await expect(db.get(DbStore.Blobs, first.id)).resolves.toBeUndefined();
		});

		it('throws ValidationError when unique blob count exceeds max batch size', async () => {
			const batch = Array.from({ length: 101 }, (_, i) => makeBlob({ id: makeBlobId(i) }));

			const rejection = blobs.createMany(batch);
			await expect(rejection).rejects.toThrow(ValidationError);
			await expect(rejection).rejects.toThrow(/Batch size must not exceed/);
		});

		it('throws CorruptRecordError when an existing stored blob fails schema validation', async () => {
			const corrupt = makeBlob({ id: makeBlobId(1), mimeType: '' });
			const duplicate = makeBlob({ id: makeBlobId(1) });
			const fresh = makeBlob({ id: makeBlobId(2), data: new Uint8Array([5, 6]) });
			await db.add(DbStore.Blobs, corrupt);

			await expect(blobs.createMany([fresh, duplicate])).rejects.toThrow(CorruptRecordError);
			await expect(db.get(DbStore.Blobs, fresh.id)).resolves.toBeUndefined();
		});

		it('throws DatabaseError when an existing blob has different data', async () => {
			const existing = makeBlob({ id: makeBlobId(1), data: new Uint8Array([1, 2]) });
			const conflicting = makeBlob({ id: makeBlobId(1), data: new Uint8Array([3, 4]) });
			const fresh = makeBlob({ id: makeBlobId(2), data: new Uint8Array([5, 6]) });
			await db.add(DbStore.Blobs, existing);

			await expect(blobs.createMany([fresh, conflicting])).rejects.toThrow(DatabaseError);
			await expect(db.get(DbStore.Blobs, fresh.id)).resolves.toBeUndefined();
		});

		it('throws TransactionError when supplied a readonly transaction even for empty list', async () => {
			const rejection = withTransaction(db, DbStore.Blobs, 'readonly', null, (tx) =>
				blobs.createMany([], tx as unknown as Parameters<BlobRepository['createMany']>[1])
			);

			await expect(rejection).rejects.toThrow(TransactionError);
		});
	});

	describe('get', () => {
		it('returns the stored blob when it exists', async () => {
			const existing = makeBlob();
			await db.add(DbStore.Blobs, existing);

			await expect(blobs.get(existing.id)).resolves.toEqual(existing);
		});

		it('returns null when the blob does not exist', async () => {
			const missingId = DEFAULT_BLOB_ID;
			await expect(blobs.get(missingId)).resolves.toBeNull();
		});

		it('reads uncommitted writes within a caller-owned transaction', async () => {
			const blob = makeBlob();

			await expect(
				withTransaction(db, DbStore.Blobs, 'readwrite', null, async (tx) => {
					await blobs.create(blob, tx);
					return blobs.get(blob.id, tx);
				})
			).resolves.toEqual(blob);
		});

		it('throws CorruptRecordError when the stored record fails schema validation', async () => {
			const corrupt = makeBlob({ mimeType: '' });
			await db.add(DbStore.Blobs, corrupt);

			const rejection = blobs.get(corrupt.id);

			await expect(rejection).rejects.toThrow(CorruptRecordError);
		});

		it('throws TransactionError when supplied a transaction without the blobs store', async () => {
			const rejection = withTransaction(db, DbStore.Repos, 'readonly', null, (tx) =>
				blobs.get(DEFAULT_BLOB_ID, tx)
			);

			await expect(rejection).rejects.toThrow(TransactionError);
		});
	});

	describe('getMany', () => {
		it('returns stored blobs when they exist', async () => {
			const first = makeBlob({ id: makeBlobId(1), data: new Uint8Array([1, 2]) });
			const second = makeBlob({ id: makeBlobId(2), data: new Uint8Array([3, 4]) });
			await Promise.all([first, second].map((b) => db.add(DbStore.Blobs, b)));

			await expect(blobs.getMany([first.id, second.id])).resolves.toEqual(
				new Map([
					[first.id, first],
					[second.id, second]
				])
			);
		});

		it('deduplicates requested IDs and omits missing blobs', async () => {
			const existing = makeBlob({ id: makeBlobId(1), data: new Uint8Array([1, 2]) });
			const missingId = makeBlobId(2);
			await db.add(DbStore.Blobs, existing);

			await expect(blobs.getMany([existing.id, existing.id, missingId])).resolves.toEqual(
				new Map([[existing.id, existing]])
			);
		});

		it('returns empty map when no ids are provided', async () => {
			const existing = makeBlob();
			await db.add(DbStore.Blobs, existing);

			await expect(blobs.getMany([])).resolves.toEqual(new Map());
		});

		it('returns empty map when no stored blobs were found', async () => {
			const existing = makeBlob({ id: makeBlobId(1) });
			const missingId = makeBlobId(2);
			await db.add(DbStore.Blobs, existing);

			await expect(blobs.getMany([missingId])).resolves.toEqual(new Map());
		});

		it('reads uncommitted writes within a caller-owned transaction', async () => {
			const existing = makeBlob({ id: makeBlobId(1) });
			const uncommitted = makeBlob({ id: makeBlobId(2) });
			await db.add(DbStore.Blobs, existing);

			await expect(
				withTransaction(db, DbStore.Blobs, 'readwrite', null, async (tx) => {
					await blobs.create(uncommitted, tx);
					return blobs.getMany([existing.id, uncommitted.id], tx);
				})
			).resolves.toEqual(
				new Map([
					[existing.id, existing],
					[uncommitted.id, uncommitted]
				])
			);
		});

		it('throws ValidationError when batch exceeds max batch size', async () => {
			const ids = Array.from({ length: 101 }, (_, i) => makeBlobId(i));
			await expect(blobs.getMany(ids)).rejects.toThrow(ValidationError);
		});

		it('throws CorruptRecordError when a stored record fails schema validation', async () => {
			const corrupt = makeBlob({ mimeType: '' });
			await db.add(DbStore.Blobs, corrupt);

			const rejection = blobs.getMany([corrupt.id]);

			await expect(rejection).rejects.toThrow(CorruptRecordError);
		});

		it('throws TransactionError when supplied a transaction without the blobs store', async () => {
			const rejection = withTransaction(db, DbStore.Repos, 'readonly', null, (tx) =>
				// getMany still validates a supplied transaction even when ids is empty
				blobs.getMany([], tx)
			);

			await expect(rejection).rejects.toThrow(TransactionError);
		});
	});

	describe('existsMany', () => {
		it('returns existing blob IDs when they exist', async () => {
			const first = makeBlob({ id: makeBlobId(1), data: new Uint8Array([1, 2]) });
			const second = makeBlob({ id: makeBlobId(2), data: new Uint8Array([3, 4]) });
			await Promise.all([first, second].map((b) => db.add(DbStore.Blobs, b)));

			await expect(blobs.existsMany([first.id, second.id])).resolves.toEqual(
				new Set([first.id, second.id])
			);
		});

		it('deduplicates requested IDs and omits missing blobs', async () => {
			const existing = makeBlob({ id: makeBlobId(1), data: new Uint8Array([1, 2]) });
			const missingId = makeBlobId(2);
			await db.add(DbStore.Blobs, existing);

			await expect(blobs.existsMany([existing.id, existing.id, missingId])).resolves.toEqual(
				new Set([existing.id])
			);
		});

		it('returns empty set when no ids are provided', async () => {
			const existing = makeBlob();
			await db.add(DbStore.Blobs, existing);

			await expect(blobs.existsMany([])).resolves.toEqual(new Set());
		});

		it('returns empty set when no stored blobs were found', async () => {
			const existing = makeBlob({ id: makeBlobId(1) });
			const missingId = makeBlobId(2);
			await db.add(DbStore.Blobs, existing);

			await expect(blobs.existsMany([missingId])).resolves.toEqual(new Set());
		});

		it('reads uncommitted writes within a caller-owned transaction', async () => {
			const existing = makeBlob({ id: makeBlobId(1) });
			const uncommitted = makeBlob({ id: makeBlobId(2) });
			await db.add(DbStore.Blobs, existing);

			await expect(
				withTransaction(db, DbStore.Blobs, 'readwrite', null, async (tx) => {
					await blobs.create(uncommitted, tx);
					return blobs.existsMany([existing.id, uncommitted.id], tx);
				})
			).resolves.toEqual(new Set([existing.id, uncommitted.id]));
		});

		it('does not throw CorruptRecordError when a stored record fails schema validation', async () => {
			const corrupt = makeBlob({ mimeType: '' });
			await db.add(DbStore.Blobs, corrupt);

			await expect(blobs.existsMany([corrupt.id])).resolves.toEqual(new Set([corrupt.id]));
		});

		it('throws ValidationError when batch exceeds max batch size', async () => {
			const ids = Array.from({ length: 101 }, (_, i) => makeBlobId(i));
			await expect(blobs.existsMany(ids)).rejects.toThrow(ValidationError);
		});

		it('throws TransactionError when supplied a transaction without the blobs store', async () => {
			const rejection = withTransaction(db, DbStore.Repos, 'readonly', null, (tx) =>
				// existsMany still validates a supplied transaction even when ids is empty
				blobs.existsMany([], tx)
			);

			await expect(rejection).rejects.toThrow(TransactionError);
		});
	});

	describe('delete', () => {
		it('removes an existing blob record', async () => {
			const existing = makeBlob();
			await db.add(DbStore.Blobs, existing);

			await blobs.delete(existing.id);

			await expect(db.get(DbStore.Blobs, existing.id)).resolves.toBeUndefined();
		});

		it('succeeds idempotently when the blob does not exist', async () => {
			await expect(blobs.delete(DEFAULT_BLOB_ID)).resolves.toBeUndefined();
		});

		it('participates in a caller-owned readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const existing = makeBlob();
			await db.add(DbStore.Blobs, existing);

			await expect(
				withTransaction(db, DbStore.Blobs, 'readwrite', null, async (tx) => {
					await blobs.delete(existing.id, tx);
					throw new AbortError('rollback');
				})
			).rejects.toThrow(AbortError);
			await expect(db.get(DbStore.Blobs, existing.id)).resolves.toEqual(existing);
		});

		it('throws TransactionError when supplied a readonly transaction', async () => {
			const existing = makeBlob();
			await db.add(DbStore.Blobs, existing);

			await expect(
				withTransaction(db, DbStore.Blobs, 'readonly', null, (tx) =>
					blobs.delete(
						existing.id,
						tx as unknown as Parameters<BlobRepository['delete']>[1]
					)
				)
			).rejects.toThrow(TransactionError);
			await expect(db.get(DbStore.Blobs, existing.id)).resolves.toEqual(existing);
		});
	});
});
