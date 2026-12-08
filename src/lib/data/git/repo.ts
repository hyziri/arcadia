/**
 * IndexedDB repository for {@link Repo} metadata records.
 *
 * Enforces {@link RepoSchema} at the storage boundary, mapping invalid inputs to
 * {@link ValidationError}, missing updates to {@link NotFoundError}, and corrupt
 * rows or IndexedDB failures to {@link DatabaseError}. Operations can run in
 * their own transaction or join a caller-supplied one.
 */

import * as v from 'valibot';

import {
	withTransaction,
	DbStore,
	type Database,
	type Transaction,
	wrapDatabaseError
} from '#lib/db';
import { DatabaseError, NotFoundError, summarizeIssues, ValidationError } from '#lib/error';
import { RepoSchema, type Repo, type RepoId } from '#lib/model';

/**
 * Repository for reading and persisting {@link Repo} metadata records in IndexedDB.
 *
 * Validates records against {@link RepoSchema} at the storage boundary and wraps
 * IndexedDB failures in {@link DatabaseError}. Methods accept an optional
 * {@link Transaction} to participate in multi-store atomic operations.
 */
export class RepoRepository {
	readonly #db: Database;

	/**
	 * Creates a new {@link RepoRepository} bound to the given database instance.
	 *
	 * @param db - Open IndexedDB database instance.
	 */
	constructor(db: Database) {
		this.#db = db;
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
		const validated = validateRepo(repo);
		await withTransaction(this.#db, DbStore.Repos, 'readwrite', transaction, (tx) =>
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
		const row = await withTransaction(this.#db, DbStore.Repos, 'readonly', transaction, (tx) =>
			wrapDatabaseError(tx.objectStore(DbStore.Repos).get(id), `Failed to get repo "${id}"`)
		);
		if (row === undefined) {
			return null;
		}
		return parseRepoRecord(row, id);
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
		const validated = validateRepo(repo);
		await withTransaction(this.#db, DbStore.Repos, 'readwrite', transaction, async (tx) => {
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
		await withTransaction(this.#db, DbStore.Repos, 'readwrite', transaction, (tx) =>
			wrapDatabaseError(tx.objectStore(DbStore.Repos).delete(id), `Failed to delete repo "${id}"`)
		);
	}
}

/** Validates a repo against {@link RepoSchema}, failing with {@link ValidationError} if invalid. */
function validateRepo(repo: Repo): Repo {
	const result = v.safeParse(RepoSchema, repo);
	if (!result.success) {
		throw new ValidationError('Invalid repo record', {
			cause: summarizeIssues(result.issues)
		});
	}
	return result.output;
}

/** Validates a stored row against {@link RepoSchema}, failing with {@link DatabaseError} on drift. */
function parseRepoRecord(row: unknown, id: RepoId): Repo {
	const result = v.safeParse(RepoSchema, row);
	if (!result.success) {
		throw new DatabaseError(`Corrupt repo record in "${DbStore.Repos}" (${id})`, {
			cause: summarizeIssues(result.issues)
		});
	}
	return result.output;
}
