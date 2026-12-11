/**
 * IndexedDB repository for immutable {@link Commit} records.
 *
 * Manages repository CRUD operations with boundary schema validation and
 * optional participation in caller-supplied transactions.
 */

import { DbStore, wrapDatabaseError, type Database, type Transaction } from '#lib/db';
import { DatabaseError, NotFoundError, ValidationError } from '#lib/error';
import { CommitSchema, type Commit, type CommitId } from '#lib/model';

import { BaseRepository } from '../repository';

/** Default limit of commit ancestors to be retrieved. */
const DEFAULT_ANCESTOR_LIMIT = 50;
/** Maximum commit ancestors that can be retrieved at once. */
const MAX_ANCESTOR_LIMIT = 500;

/**
 * Repository for reading and persisting immutable {@link Commit} records in IndexedDB.
 *
 * Commits are content-addressed and immutable, so no update operation is provided.
 * Methods accept an optional {@link Transaction} to participate in multi-store
 * atomic operations.
 */
export class CommitRepository extends BaseRepository<typeof DbStore.Commits> {
	/**
	 * Creates a new {@link CommitRepository} bound to the given database instance.
	 *
	 * @param db - Open IndexedDB database instance.
	 */
	constructor(db: Database) {
		super(db, DbStore.Commits, CommitSchema, 'commit');
	}

	/**
	 * Persists a new {@link Commit} record, or returns the existing record if one with
	 * the same ID already exists.
	 *
	 * @param commit - Commit record to create.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @returns The newly persisted or existing validated {@link Commit} record.
	 * @throws {ValidationError} If `commit` fails schema validation or it references itself as its parent.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, stored record fails schema validation, a stored commit with the same ID has different content, or the IndexedDB operation fails.
	 */
	async create(commit: Commit, transaction?: Transaction<'readwrite'>): Promise<Commit> {
		const validated = this.validate(commit);

		if (validated.parentId === validated.id) {
			throw new ValidationError(`Commit "${validated.id}" cannot reference itself as its parent`);
		}

		return this.withTransaction('readwrite', transaction, async (tx) => {
			const store = tx.objectStore(this.storeName);
			const existing = await wrapDatabaseError(
				store.get(validated.id),
				`Failed to check commit exists "${validated.id}"`
			);

			if (existing === undefined) {
				await wrapDatabaseError(store.add(validated), `Failed to create commit "${validated.id}"`);
				return validated;
			}

			const existingCommit = this.parseRecord(existing, validated.id);

			if (
				existingCommit.parentId !== validated.parentId ||
				existingCommit.treeId !== validated.treeId ||
				existingCommit.message !== validated.message ||
				existingCommit.createdAt !== validated.createdAt
			) {
				throw new DatabaseError(`Commit "${validated.id}" already exists with different content`);
			}

			return existingCommit;
		});
	}

	/**
	 * Retrieves a {@link Commit} record by commit ID.
	 *
	 * @param id - Identifier of the commit to retrieve.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns The validated {@link Commit} record, or `null` if not found.
	 * @throws {DatabaseError} If the stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async get(id: CommitId, transaction?: Transaction): Promise<Commit | null> {
		const row = await this.withTransaction('readonly', transaction, (tx) =>
			wrapDatabaseError(tx.objectStore(this.storeName).get(id), `Failed to get commit "${id}"`)
		);
		if (row === undefined) {
			return null;
		}
		return this.parseRecord(row, id);
	}

	/**
	 * Retrieves ancestor {@link Commit} records starting from `id` by walking the `parentId` chain,
	 * ordered newest to oldest.
	 *
	 * @param id - Identifier of the starting commit.
	 * @param limit - Maximum amount of commit ancestors to retrieve (defaults to {@link DEFAULT_ANCESTOR_LIMIT}, max {@link MAX_ANCESTOR_LIMIT}).
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns Ancestor {@link Commit} records, stopping when `limit` is reached or `parentId` is `null`.
	 * @throws {ValidationError} If `limit` is not an integer between 1 and {@link MAX_ANCESTOR_LIMIT}.
	 * @throws {NotFoundError} If the starting commit does not exist.
	 * @throws {DatabaseError} If a stored record fails schema validation, a cycle is detected in the ancestor chain, an ancestor commit is missing, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async getAncestors(
		id: CommitId,
		limit = DEFAULT_ANCESTOR_LIMIT,
		transaction?: Transaction
	): Promise<Commit[]> {
		if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ANCESTOR_LIMIT) {
			throw new ValidationError(
				`Ancestor limit must be an integer between 1 and ${MAX_ANCESTOR_LIMIT}, got ${limit}`
			);
		}

		return this.withTransaction('readonly', transaction, async (tx) => {
			const store = tx.objectStore(this.storeName);
			const ancestors: Commit[] = [];
			const visited = new Set<CommitId>();
			let currentId: CommitId | null = id;

			while (currentId !== null && ancestors.length < limit) {
				if (visited.has(currentId)) {
					throw new DatabaseError(`Cycle detected in commit history at "${currentId}"`);
				}
				visited.add(currentId);

				const row = await wrapDatabaseError(
					store.get(currentId),
					`Failed to get commit "${currentId}"`
				);
				if (row === undefined) {
					if (ancestors.length === 0) {
						throw new NotFoundError(`Commit "${id}" not found`);
					}
					throw new DatabaseError(`Missing ancestor commit "${currentId}" in chain for "${id}"`);
				}
				const commit = this.parseRecord(row, currentId);
				ancestors.push(commit);
				currentId = commit.parentId;
			}

			return ancestors;
		});
	}

	/**
	 * Deletes an unreferenced {@link Commit} record by commit ID.
	 *
	 * Intended only for garbage collection; normal workflows should delete
	 * or move refs and let GC reclaim unreachable commits.
	 *
	 * @param id - Identifier of the commit to delete.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, or the IndexedDB delete fails.
	 */
	async delete(id: CommitId, transaction?: Transaction<'readwrite'>): Promise<void> {
		await this.withTransaction('readwrite', transaction, (tx) =>
			wrapDatabaseError(
				tx.objectStore(this.storeName).delete(id),
				`Failed to delete commit "${id}"`
			)
		);
	}
}
