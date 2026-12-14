/**
 * IndexedDB repository for {@link Ref} branch pointers.
 *
 * Manages per-repository refs keyed by `(repoId, name)` with boundary schema
 * validation and optional participation in caller-supplied transactions.
 */

import { DbStore, type Database, type Transaction } from '#lib/db';
import { RefSchema, type CommitId, type Ref, type RepoId } from '#lib/model';

import { BaseRepository } from '../repository';

/**
 * Repository for reading and persisting {@link Ref} branch pointers in IndexedDB.
 *
 * Methods accept an optional {@link Transaction} to participate in multi-store
 * atomic operations.
 */
export class RefRepository extends BaseRepository<typeof DbStore.Refs> {
	/**
	 * Creates a new {@link RefRepository} bound to the given database instance.
	 *
	 * @param db - Open IndexedDB database instance.
	 */
	constructor(db: Database) {
		super(db, DbStore.Refs, RefSchema, 'ref');
	}

	/**
	 * Persists a new {@link Ref} record in the `refs` object store.
	 *
	 * @param ref - Ref record to create.
	 * @param transaction - Optional existing readwrite transaction to reuse.
	 * @returns The validated {@link Ref} record that was persisted.
	 * @throws {ValidationError} If `ref` fails schema validation.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, or the IndexedDB write fails (for example, on a duplicate key).
	 */
	async create(ref: Ref, transaction?: Transaction<'readwrite'>): Promise<Ref> {
		return this.createRecord(
			ref,
			[ref.repoId, ref.name],
			transaction,
			formatRefKey(ref.repoId, ref.name)
		);
	}

	/**
	 * Retrieves a {@link Ref} record by repository ID and ref name from the `refs` object store.
	 *
	 * @param repoId - Identifier of the repository owning the ref.
	 * @param refName - Name of the ref to retrieve.
	 * @param transaction - Optional existing transaction to reuse.
	 * @returns The validated {@link Ref} record, or `null` if not found.
	 * @throws {DatabaseError} If the stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async get(repoId: RepoId, refName: string, transaction?: Transaction): Promise<Ref | null> {
		return this.getRecord([repoId, refName], transaction, formatRefKey(repoId, refName));
	}

	/**
	 * Updates the target commit of an existing {@link Ref} record in the `refs` object store.
	 *
	 * @param repoId - Identifier of the repository the ref to update belongs to.
	 * @param refName - Name of the ref to update.
	 * @param commitId - New target commit ID, or `null` to clear the target.
	 * @param transaction - Optional existing readwrite transaction to reuse.
	 * @returns The validated {@link Ref} record that was persisted.
	 * @throws {ValidationError} If the merged record fails schema validation.
	 * @throws {NotFoundError} If no existing ref for `(repoId, refName)` is found.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, or the IndexedDB write fails.
	 */
	async update(
		repoId: RepoId,
		refName: string,
		commitId: CommitId | null,
		transaction?: Transaction<'readwrite'>
	): Promise<Ref> {
		return this.updateRecord(
			[repoId, refName],
			{ commitId },
			transaction,
			formatRefKey(repoId, refName)
		);
	}

	/**
	 * Deletes a {@link Ref} record by repository ID and ref name from the `refs` object store.
	 *
	 * @param repoId - Identifier of the repository owning the ref.
	 * @param refName - Name of the ref to delete.
	 * @param transaction - Optional existing readwrite transaction to reuse.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, or the IndexedDB delete fails.
	 */
	async delete(
		repoId: RepoId,
		refName: string,
		transaction?: Transaction<'readwrite'>
	): Promise<void> {
		return this.deleteRecord([repoId, refName], transaction, formatRefKey(repoId, refName));
	}
}

/** Formats a composite `(repoId, refName)` key for error context. */
function formatRefKey(repoId: RepoId, refName: string): string {
	return `repoId=${repoId}, ref=${refName}`;
}
