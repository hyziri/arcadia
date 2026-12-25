/**
 * IndexedDB repository for immutable {@link GitBlob} records.
 *
 * Manages repository CRUD operations with boundary schema validation and
 * optional participation in caller-supplied transactions.
 */

import { DbStore, type Database, type Transaction } from '#lib/db';
import { GitBlobSchema, type BlobId, type GitBlob } from '#lib/model';

import { BaseRepository } from '../repository';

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
		return this.createIdempotentRecord(blob, blob.id, blobsEqual, transaction);
	}

	/**
	 * Persists a batch of {@link GitBlob} records atomically, returning existing matching
	 * records when a blob with the same ID already exists.
	 *
	 * @param blobs - Blob records to create.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @returns A map of {@link BlobId} to newly persisted or existing validated {@link GitBlob} records.
	 * @throws {ValidationError} If any blob fails schema validation, duplicate IDs in `blobs` conflict, or unique blob count exceeds the maximum batch size.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, a stored record fails schema validation, an existing blob with the same ID has different data, or the IndexedDB operation fails.
	 */
	async createMany(
		blobs: GitBlob[],
		transaction?: Transaction<'readwrite'>
	): Promise<Map<BlobId, GitBlob>> {
		return this.createManyIdempotentRecords(blobs, (blob) => blob.id, blobsEqual, transaction);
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
		return this.getRecord(id, transaction);
	}

	/**
	 * Retrieves a batch of {@link GitBlob} records by IDs.
	 *
	 * @param ids - Identifiers of the blobs to retrieve.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns A map of {@link BlobId} to validated {@link GitBlob} records for matching blobs found (missing IDs are omitted).
	 * @throws {ValidationError} If the number of unique `ids` exceeds the maximum batch size.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async getMany(ids: BlobId[], transaction?: Transaction): Promise<Map<BlobId, GitBlob>> {
		return this.getManyRecords(ids, transaction);
	}

	/**
	 * Checks existence of a batch of {@link GitBlob} records by IDs.
	 *
	 * @param ids - Identifiers of the blobs to check.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns A set of {@link BlobId}s for matching blobs found (missing IDs are omitted).
	 * @throws {ValidationError} If the number of unique `ids` exceeds the maximum batch size.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async existsMany(ids: BlobId[], transaction?: Transaction): Promise<Set<BlobId>> {
		return this.existsManyRecords(ids, transaction);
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
		return this.deleteRecord(id, transaction);
	}
}

/** Returns whether two {@link GitBlob} records have identical metadata and byte payloads. */
function blobsEqual(a: GitBlob, b: GitBlob): boolean {
	if (a.mimeType !== b.mimeType || a.data.byteLength !== b.data.byteLength) {
		return false;
	}

	for (let i = 0; i < a.data.byteLength; i++) {
		if (a.data[i] !== b.data[i]) {
			return false;
		}
	}

	return true;
}
