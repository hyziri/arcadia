/**
 * IndexedDB repository for {@link Repo} metadata records.
 *
 * Manages repository CRUD operations with boundary schema validation and
 * optional participation in caller-supplied transactions.
 */

import { DbStore, type Database, type Transaction } from '#lib/db';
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
		return this.createRecord(repo, repo.id, transaction);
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
		return this.getRecord(id, transaction);
	}

	/**
	 * Updates an existing {@link Repo} record in the `repos` object store.
	 *
	 * @param id - Identifier of the repository to update.
	 * @param patch - Partial repo fields to merge into existing repo.
	 * @param transaction - Optional existing readwrite transaction to reuse.
	 * @returns The validated {@link Repo} record that was persisted.
	 * @throws {ValidationError} If `patch` is empty or the merged record fails schema validation.
	 * @throws {NotFoundError} If no existing repo with `id` is found.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, or the IndexedDB write fails.
	 */
	async update(
		id: RepoId,
		patch: Partial<Pick<Repo, 'headRef' | 'updatedAt'>>,
		transaction?: Transaction<'readwrite'>
	): Promise<Repo> {
		const safePatch: Partial<Repo> = {
			...(patch.headRef !== undefined && { headRef: patch.headRef }),
			...(patch.updatedAt !== undefined && { updatedAt: patch.updatedAt })
		};

		return this.updateRecord(id, safePatch, transaction);
	}

	/**
	 * Deletes a {@link Repo} record by ID from the `repos` object store.
	 *
	 * @param id - Identifier of the repository to delete.
	 * @param transaction - Optional existing readwrite transaction to reuse.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, or the IndexedDB delete fails.
	 */
	async delete(id: RepoId, transaction?: Transaction<'readwrite'>): Promise<void> {
		return this.deleteRecord(id, transaction);
	}
}
