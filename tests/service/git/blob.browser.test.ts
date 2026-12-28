import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DbStore, withTransaction, type Database } from '#lib/db';
import { GitService } from '#lib/service';

import { createTestDb, DEFAULT_BLOB_ID, makeBlob, makeBlobId, type TestDb } from '../../common';

let testDb: TestDb;
let db: Database;
let git: GitService;

describe('GitService (blob)', () => {
	beforeEach(async () => {
		testDb = await createTestDb('git-service-blob');
		db = testDb.db;
		git = new GitService(db);
	});

	afterEach(async () => {
		await testDb.cleanup();
	});

	describe('getBlob', () => {
		it('returns the blob when it exists', async () => {
			const existing = makeBlob();
			await db.add(DbStore.Blobs, existing);

			await expect(git.getBlob(existing.id)).resolves.toEqual(existing);
		});

		it('returns null when the blob does not exist', async () => {
			await expect(git.getBlob(DEFAULT_BLOB_ID)).resolves.toBeNull();
		});

		it('reads uncommitted writes within a caller-supplied transaction', async () => {
			const blob = makeBlob();

			await expect(
				withTransaction(db, DbStore.Blobs, 'readwrite', null, async (tx) => {
					await tx.objectStore(DbStore.Blobs).add(blob);
					return git.getBlob(blob.id, tx);
				})
			).resolves.toEqual(blob);
		});
	});

	describe('getManyBlobs', () => {
		it('returns a map of found blobs keyed by id', async () => {
			const first = makeBlob({ id: makeBlobId(1) });
			const second = makeBlob({ id: makeBlobId(2), mimeType: 'text/plain' });
			const missingId = makeBlobId(3);
			await Promise.all([first, second].map((b) => db.add(DbStore.Blobs, b)));

			await expect(git.getManyBlobs([first.id, second.id, missingId])).resolves.toEqual(
				new Map([
					[first.id, first],
					[second.id, second]
				])
			);
		});

		it('reads uncommitted writes within a caller-supplied transaction', async () => {
			const blob = makeBlob();

			await expect(
				withTransaction(db, DbStore.Blobs, 'readwrite', null, async (tx) => {
					await tx.objectStore(DbStore.Blobs).add(blob);
					return git.getManyBlobs([blob.id], tx);
				})
			).resolves.toEqual(new Map([[blob.id, blob]]));
		});
	});
});
