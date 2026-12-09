/**
 * IndexedDB repository for {@link Ref} branch pointers.
 *
 * Manages per-repository refs keyed by `(repoId, name)` with boundary schema
 * validation and optional participation in caller-supplied transactions.
 */

import { DbStore, type Database, type Transaction, wrapDatabaseError } from '#lib/db';
import { NotFoundError } from '#lib/error';
import { RefSchema, type Ref, type RepoId } from '#lib/model';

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
		const validated = this.validate(ref);
		await this.withTransaction('readwrite', transaction, (tx) =>
			wrapDatabaseError(
				tx.objectStore(this.storeName).add(validated),
				`Failed to create ref "${validated.name}" for repo ID "${validated.repoId}"`
			)
		);
		return validated;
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
		const row = await this.withTransaction('readonly', transaction, (tx) =>
			wrapDatabaseError(
				tx.objectStore(this.storeName).get([repoId, refName]),
				`Failed to get ref "${refName}" for repo ID "${repoId}"`
			)
		);
		if (row === undefined) {
			return null;
		}
		return this.parseRecord(row, `repo ID: ${repoId}, ref: ${refName}`);
	}

	/**
	 * Updates an existing {@link Ref} record in the `refs` object store.
	 *
	 * @param ref - Ref record to update.
	 * @param transaction - Optional existing readwrite transaction to reuse.
	 * @returns The validated {@link Ref} record that was persisted.
	 * @throws {ValidationError} If `ref` fails schema validation.
	 * @throws {NotFoundError} If no existing ref for `(ref.repoId, ref.name)` is found.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, or the IndexedDB write fails.
	 */
	async update(ref: Ref, transaction?: Transaction<'readwrite'>): Promise<Ref> {
		const validated = this.validate(ref);
		await this.withTransaction('readwrite', transaction, async (tx) => {
			const store = tx.objectStore(this.storeName);
			const existing = await wrapDatabaseError(
				store.getKey([validated.repoId, validated.name]),
				`Failed to check ref exists "${validated.name}" for repo ID "${validated.repoId}"`
			);
			if (existing === undefined) {
				throw new NotFoundError(
					`Ref "${validated.name}" not found for repo ID "${validated.repoId}"`
				);
			}
			await wrapDatabaseError(
				store.put(validated),
				`Failed to update ref "${validated.name}" for repo ID "${validated.repoId}"`
			);
		});
		return validated;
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
		await this.withTransaction('readwrite', transaction, (tx) =>
			wrapDatabaseError(
				tx.objectStore(this.storeName).delete([repoId, refName]),
				`Failed to delete ref "${refName}" for repo ID "${repoId}"`
			)
		);
	}
}
