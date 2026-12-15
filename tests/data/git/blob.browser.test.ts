import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BlobRepository } from '#lib/data';
import type { GitBlob } from '#lib/model';
import { DbStore, withTransaction, type Database } from '#lib/db';
import { AppError, DatabaseError, ValidationError } from '#lib/error';

import { createTestDb, DEFAULT_BLOB_ID, makeBlob, makeBlobId, type TestDb } from '../../common';

let testDb: TestDb;
let db: Database;
let blobs: BlobRepository;

describe('BlobRepository', () => {
	beforeEach(async () => {
		testDb = await createTestDb('arcadia-blob-test');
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
				withTransaction(db, DbStore.Blobs, 'readwrite', undefined, async (tx) => {
					await blobs.create(blob, tx);
					throw new AbortError('rollback');
				})
			).rejects.toThrow(AbortError);
			await expect(db.get(DbStore.Blobs, blob.id)).resolves.toBeUndefined();
		});

		it('throws ValidationError for invalid blob input without writing', async () => {
			const invalid = makeBlob({ size: -1 });

			await expect(blobs.create(invalid)).rejects.toThrow(ValidationError);
			await expect(db.get(DbStore.Blobs, invalid.id)).resolves.toBeUndefined();
		});

		it('throws DatabaseError when a duplicate exists and the stored record fails schema validation', async () => {
			const corrupt = makeBlob({ size: -1 });
			const duplicate = makeBlob({ id: corrupt.id });
			await db.add(DbStore.Blobs, corrupt);

			const rejection = blobs.create(duplicate);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/Corrupt blob record/);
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

		it('throws DatabaseError when supplied a readonly transaction', async () => {
			const blob = makeBlob();

			const rejection = withTransaction(db, DbStore.Blobs, 'readonly', undefined, (tx) =>
				blobs.create(blob, tx as unknown as Parameters<BlobRepository['create']>[1])
			);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(
				/Supplied transaction must be opened in readwrite mode/
			);
			await expect(db.get(DbStore.Blobs, blob.id)).resolves.toBeUndefined();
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
				withTransaction(db, DbStore.Blobs, 'readwrite', undefined, async (tx) => {
					await blobs.create(blob, tx);
					return blobs.get(blob.id, tx);
				})
			).resolves.toEqual(blob);
		});

		it('throws DatabaseError when the stored record fails schema validation', async () => {
			const corrupt = makeBlob({ size: -1 });
			await db.add(DbStore.Blobs, corrupt);

			const rejection = blobs.get(corrupt.id);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/Corrupt blob record/);
		});

		it('throws DatabaseError when supplied a transaction without the blobs store', async () => {
			const rejection = withTransaction(db, DbStore.Repos, 'readonly', undefined, (tx) =>
				blobs.get(DEFAULT_BLOB_ID, tx)
			);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(
				/Supplied transaction does not contain required store/
			);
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
				withTransaction(db, DbStore.Blobs, 'readwrite', undefined, async (tx) => {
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

		it('throws DatabaseError when a stored record fails schema validation', async () => {
			const corrupt = makeBlob({ size: -1 });
			await db.add(DbStore.Blobs, corrupt);

			const rejection = blobs.getMany([corrupt.id]);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/Corrupt blob record/);
		});

		it('throws DatabaseError when supplied a transaction without the blobs store', async () => {
			const rejection = withTransaction(db, DbStore.Repos, 'readonly', undefined, (tx) =>
				// getMany still validates a supplied transaction even when ids is empty
				blobs.getMany([], tx)
			);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(
				/Supplied transaction does not contain required store/
			);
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
				withTransaction(db, DbStore.Blobs, 'readwrite', undefined, async (tx) => {
					await blobs.delete(existing.id, tx);
					throw new AbortError('rollback');
				})
			).rejects.toThrow(AbortError);
			await expect(db.get(DbStore.Blobs, existing.id)).resolves.toEqual(existing);
		});

		it('throws DatabaseError when supplied a readonly transaction', async () => {
			const existing = makeBlob();
			await db.add(DbStore.Blobs, existing);

			await expect(
				withTransaction(db, DbStore.Blobs, 'readonly', undefined, (tx) =>
					blobs.delete(
						existing.id,
						tx as unknown as Parameters<BlobRepository['delete']>[1]
					)
				)
			).rejects.toThrow(DatabaseError);
			await expect(db.get(DbStore.Blobs, existing.id)).resolves.toEqual(existing);
		});
	});
});
