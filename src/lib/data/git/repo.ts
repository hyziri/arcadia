/**
 * IndexedDB repository for {@link Repo} metadata records.
 *
 * Manages repository CRUD operations with boundary schema validation and
 * optional participation in caller-supplied transactions.
 */

import { DbStore, type Database, type Transaction, wrapDatabaseError } from '#lib/db';
import { NotFoundError } from '#lib/error';
import { RepoSchema, type Repo, type RepoId } from '#lib/model';

import { BaseRepository } from '../repository';

/**
 * Repository for reading and persisting {@link Repo} metadata records in IndexedDB.
 *
 * Methods accept an optional {@link Transaction} to participate in multi-store
 * atomic operations.
 */
export class RepoRepository extends BaseRepository<typeof DbStore.Repos> {
	/**
	 * Creates a new {@link RepoRepository} bound to the given database instance.
	 *
	 * @param db - Open IndexedDB database instance.
	 */
	constructor(db: Database) {
		super(db, DbStore.Repos, RepoSchema, 'repo');
	}

	/**
	 * Persists a new {@link Repo} record in the `repos` object store.
	 *
	 * @param repo - Repository metadata record to create.
	 * @param transaction - Optional existing readwrite transaction to reuse.
	 * @returns The validated {@link Repo} record that was persisted.
	 * @throws {ValidationError} If `repo` fails schema validation.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, or the IndexedDB write fails (for example, on a duplicate ID).
	 */
	async create(repo: Repo, transaction?: Transaction<'readwrite'>): Promise<Repo> {
		const validated = this.validate(repo);
		await this.withTransaction('readwrite', transaction, (tx) =>
			wrapDatabaseError(
				tx.objectStore(DbStore.Repos).add(validated),
				`Failed to create repo "${validated.id}"`
			)
		);
		return validated;
	}

	/**
	 * Retrieves a {@link Repo} record by ID from the `repos` object store.
	 *
	 * @param id - Identifier of the repository to retrieve.
	 * @param transaction - Optional existing transaction to reuse.
	 * @returns The validated {@link Repo} record, or `null` if not found.
	 * @throws {DatabaseError} If the stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async get(id: RepoId, transaction?: Transaction): Promise<Repo | null> {
		const row = await this.withTransaction('readonly', transaction, (tx) =>
			wrapDatabaseError(tx.objectStore(DbStore.Repos).get(id), `Failed to get repo "${id}"`)
		);
		if (row === undefined) {
			return null;
		}
		return this.parseRecord(row, id);
	}

	/**
	 * Updates an existing {@link Repo} record in the `repos` object store.
	 *
	 * @param repo - Repository metadata record to update.
	 * @param transaction - Optional existing readwrite transaction to reuse.
	 * @returns The validated {@link Repo} record that was persisted.
	 * @throws {ValidationError} If `repo` fails schema validation.
	 * @throws {NotFoundError} If no existing repo with `repo.id` is found.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, or the IndexedDB write fails.
	 */
	async update(repo: Repo, transaction?: Transaction<'readwrite'>): Promise<Repo> {
		const validated = this.validate(repo);
		await this.withTransaction('readwrite', transaction, async (tx) => {
			const store = tx.objectStore(DbStore.Repos);
			const existing = await wrapDatabaseError(
				store.getKey(validated.id),
				`Failed to check repo exists "${validated.id}"`
			);
			if (existing === undefined) {
				throw new NotFoundError(`Repo "${validated.id}" not found`);
			}
			await wrapDatabaseError(store.put(validated), `Failed to update repo "${validated.id}"`);
		});
		return validated;
	}

	/**
	 * Deletes a {@link Repo} record by ID from the `repos` object store.
	 *
	 * @param id - Identifier of the repository to delete.
	 * @param transaction - Optional existing readwrite transaction to reuse.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, or the IndexedDB delete fails.
	 */
	async delete(id: RepoId, transaction?: Transaction<'readwrite'>): Promise<void> {
		await this.withTransaction('readwrite', transaction, (tx) =>
			wrapDatabaseError(tx.objectStore(DbStore.Repos).delete(id), `Failed to delete repo "${id}"`)
		);
	}
}
