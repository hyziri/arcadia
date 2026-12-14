/**
 * IndexedDB repository for {@link Ref} branch pointers.
 *
 * Manages per-repository refs keyed by `(repoId, name)` with boundary schema
 * validation and optional participation in caller-supplied transactions.
 */

import { DbStore, wrapDatabaseError, type Database, type Transaction } from '#lib/db';
import { ValidationError } from '#lib/error';
import {
	afterCursor,
	beforeCursor,
	RefSchema,
	type CommitId,
	type KeysetCursor,
	type Page,
	type Ref,
	type RepoId
} from '#lib/model';

import { BaseRepository } from '../repository';

/** Default limit of refs to be retrieved. */
const DEFAULT_REF_LIMIT = 25;
/** Maximum refs that can be retrieved at once. */
const MAX_REF_LIMIT = 100;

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
	 * Retrieves a page of {@link Ref} records by repository ID from the `refs` object store.
	 *
	 * @param repoId - Identifier of the repository owning the refs.
	 * @param cursor - Optional pagination cursor to retrieve a page before or after.
	 * @param limit - Maximum number of refs to retrieve (default: {@link DEFAULT_REF_LIMIT}).
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns A page of validated {@link Ref} records with pagination cursors.
	 * @throws {ValidationError} If `limit` is not an integer between 1 and {@link MAX_REF_LIMIT}.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async getPaginated(
		repoId: RepoId,
		cursor?: KeysetCursor,
		limit = DEFAULT_REF_LIMIT,
		transaction?: Transaction
	): Promise<Page<Ref>> {
		if (!Number.isInteger(limit) || limit < 1 || limit > MAX_REF_LIMIT) {
			throw new ValidationError(
				`Ref limit must be an integer between 1 and ${MAX_REF_LIMIT}, got ${limit}`
			);
		}

		const isBackward = cursor?.direction === 'before';
		// In IndexedDB key collation, arrays sort after strings, so `[repoId, []]`
		// is an exact exclusive upper bound for all `[repoId, string]` keys.
		const range =
			cursor === undefined
				? IDBKeyRange.bound([repoId], [repoId, []], false, true)
				: cursor.direction === 'after'
					? IDBKeyRange.bound([repoId, cursor.key], [repoId, []], true, true)
					: IDBKeyRange.bound([repoId], [repoId, cursor.key], false, true);

		const entries = await this.withTransaction('readonly', transaction, async (tx) => {
			const store = tx.objectStore(this.storeName);
			const rows: Ref[] = [];

			let dbCursor = await wrapDatabaseError(
				store.openCursor(range, isBackward ? 'prev' : 'next'),
				`Failed to list refs for repo (${repoId})`
			);

			while (dbCursor !== null) {
				rows.push(this.parseRecord(dbCursor.value, formatRefKey(repoId, dbCursor.primaryKey[1])));
				if (rows.length > limit) {
					break;
				}
				dbCursor = await wrapDatabaseError(
					dbCursor.continue(),
					`Failed to continue listing refs for repo (${repoId})`
				);
			}

			return rows;
		});

		const hasMore = entries.length > limit;
		if (hasMore) {
			entries.pop();
		}
		if (isBackward) {
			entries.reverse();
		}

		if (entries.length === 0) {
			return { entries, beforeCursor: null, afterCursor: null };
		}

		const first = entries[0].name;
		const last = entries[entries.length - 1].name;

		return {
			entries,
			beforeCursor: isBackward
				? hasMore
					? beforeCursor(first)
					: null
				: cursor !== undefined
					? beforeCursor(first)
					: null,
			afterCursor: isBackward ? afterCursor(last) : hasMore ? afterCursor(last) : null
		};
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
