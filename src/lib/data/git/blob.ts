/**
 * IndexedDB repository for immutable {@link GitBlob} records.
 *
 * Manages repository CRUD operations with boundary schema validation and
 * optional participation in caller-supplied transactions.
 */

import { DbStore, wrapDatabaseError, type Database, type Transaction } from '#lib/db';
import { DatabaseError, ValidationError } from '#lib/error';
import { GitBlobSchema, type BlobId, type GitBlob } from '#lib/model';

import { BaseRepository } from '../repository';

/** Maximum blobs that can be retrieved at once. */
const MAX_BATCH_SIZE = 50;

/**
 * Repository for reading and persisting immutable {@link GitBlob} records in IndexedDB.
 *
 * Blobs are content-addressed and immutable, so no update operation is provided.
 * Methods accept an optional {@link Transaction} to participate in multi-store
 * atomic operations.
 */
export class BlobRepository extends BaseRepository<typeof DbStore.Blobs> {
	/**
	 * Creates a new {@link BlobRepository} bound to the given database instance.
	 *
	 * @param db - Open IndexedDB database instance.
	 */
	constructor(db: Database) {
		super(db, DbStore.Blobs, GitBlobSchema, 'blob');
	}

	/**
	 * Persists a new {@link GitBlob} record, or returns the existing record if one with
	 * the same ID already exists.
	 *
	 * @param blob - Blob record to create.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @returns The newly persisted or existing validated {@link GitBlob} record.
	 * @throws {ValidationError} If `blob` fails schema validation.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, stored record fails schema validation, a stored blob with the same ID has different data, or the IndexedDB operation fails.
	 */
	async create(blob: GitBlob, transaction?: Transaction<'readwrite'>): Promise<GitBlob> {
		const validated = this.validate(blob);

		return this.withTransaction('readwrite', transaction, async (tx) => {
			const store = tx.objectStore(this.storeName);
			const existing = await wrapDatabaseError(
				store.get(validated.id),
				`Failed to get blob "${validated.id}"`
			);

			if (existing === undefined) {
				await wrapDatabaseError(store.add(validated), `Failed to create blob "${validated.id}"`);
				return validated;
			}

			const existingBlob = this.parseRecord(existing, validated.id);

			if (!blobsEqual(existingBlob, validated)) {
				throw new DatabaseError(`Blob "${validated.id}" already exists with different data`);
			}

			return existingBlob;
		});
	}

	/**
	 * Retrieves a {@link GitBlob} record by ID.
	 *
	 * @param id - Identifier of the blob to retrieve.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns The validated {@link GitBlob} record, or `null` if not found.
	 * @throws {DatabaseError} If the stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async get(id: BlobId, transaction?: Transaction): Promise<GitBlob | null> {
		const row = await this.withTransaction('readonly', transaction, (tx) =>
			wrapDatabaseError(tx.objectStore(this.storeName).get(id), `Failed to get blob "${id}"`)
		);
		if (row === undefined) {
			return null;
		}
		return this.parseRecord(row, id);
	}

	/**
	 * Retrieves a batch of {@link GitBlob} records by IDs.
	 *
	 * @param ids - Identifiers of the blobs to retrieve.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns A map of {@link BlobId} to validated {@link GitBlob} records for matching blobs found (missing IDs are omitted).
	 * @throws {ValidationError} If the number of unique `ids` exceeds {@link MAX_BATCH_SIZE}.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async getMany(ids: BlobId[], transaction?: Transaction): Promise<Map<BlobId, GitBlob>> {
		const uniqueIds = [...new Set(ids)];
		if (uniqueIds.length > MAX_BATCH_SIZE) {
			throw new ValidationError(
				`Batch size must not exceed ${MAX_BATCH_SIZE}, got ${uniqueIds.length}`
			);
		}
		if (uniqueIds.length === 0 && !transaction) {
			return new Map();
		}

		const rows = await this.withTransaction('readonly', transaction, (tx) => {
			const store = tx.objectStore(this.storeName);
			return Promise.all(
				uniqueIds.map((id) => wrapDatabaseError(store.get(id), `Failed to get blob "${id}"`))
			);
		});

		const result = new Map<BlobId, GitBlob>();
		for (let i = 0; i < uniqueIds.length; i++) {
			const row = rows[i];
			if (row !== undefined) {
				const id = uniqueIds[i];
				result.set(id, this.parseRecord(row, id));
			}
		}

		return result;
	}

	/**
	 * Deletes an unreferenced {@link GitBlob} record by ID.
	 *
	 * Intended only for garbage collection; normal workflows should delete
	 * or move refs and let GC reclaim unreachable blobs.
	 *
	 * @param id - Identifier of the blob to delete.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, or the IndexedDB delete fails.
	 */
	async delete(id: BlobId, transaction?: Transaction<'readwrite'>): Promise<void> {
		await this.withTransaction('readwrite', transaction, (tx) =>
			wrapDatabaseError(tx.objectStore(this.storeName).delete(id), `Failed to delete blob "${id}"`)
		);
	}
}

/** Returns whether two {@link GitBlob} records have identical metadata and byte payloads. */
function blobsEqual(a: GitBlob, b: GitBlob): boolean {
	if (a.mimeType !== b.mimeType || a.size !== b.size || a.data.byteLength !== b.data.byteLength) {
		return false;
	}

	for (let i = 0; i < a.data.byteLength; i++) {
		if (a.data[i] !== b.data[i]) {
			return false;
		}
	}

	return true;
}
