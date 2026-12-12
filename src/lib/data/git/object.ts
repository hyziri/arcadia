/**
 * IndexedDB repository for immutable {@link GitObject} records.
 *
 * Manages repository CRUD operations with boundary schema validation and
 * optional participation in caller-supplied transactions.
 */

import { DbStore, wrapDatabaseError, type Database, type Transaction } from '#lib/db';
import { DatabaseError, ValidationError } from '#lib/error';
import { GitObjectSchema, type GitObject, type ObjectId, type TreeEntry } from '#lib/model';

import { BaseRepository } from '../repository';

/** Maximum objects that can be retrieved at once. */
const MAX_BATCH_SIZE = 50;

/**
 * Repository for reading and persisting immutable {@link GitObject} records in IndexedDB.
 *
 * Objects are content-addressed and immutable, so no update operation is provided.
 * Methods accept an optional {@link Transaction} to participate in multi-store
 * atomic operations.
 */
export class ObjectRepository extends BaseRepository<typeof DbStore.Objects> {
	/**
	 * Creates a new {@link ObjectRepository} bound to the given database instance.
	 *
	 * @param db - Open IndexedDB database instance.
	 */
	constructor(db: Database) {
		super(db, DbStore.Objects, GitObjectSchema, 'object');
	}

	/**
	 * Persists a new {@link GitObject} record, or returns the existing record if one with
	 * the same ID already exists.
	 *
	 * @param object - Object record to create.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @returns The newly persisted or existing validated {@link GitObject} record.
	 * @throws {ValidationError} If `object` fails schema validation.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, stored record fails schema validation, a stored object with the same ID has different data, or the IndexedDB operation fails.
	 */
	async create(object: GitObject, transaction?: Transaction<'readwrite'>): Promise<GitObject> {
		const validated = this.validate(object);

		return this.withTransaction('readwrite', transaction, async (tx) => {
			const store = tx.objectStore(this.storeName);
			const existing = await wrapDatabaseError(
				store.get(validated.id),
				`Failed to get object "${validated.id}"`
			);

			if (existing === undefined) {
				await wrapDatabaseError(store.add(validated), `Failed to create object "${validated.id}"`);
				return validated;
			}

			const existingObject = this.parseRecord(existing, validated.id);

			if (!objectsEqual(existingObject, validated)) {
				throw new DatabaseError(`Object "${validated.id}" already exists with different data`);
			}

			return existingObject;
		});
	}

	/**
	 * Retrieves a {@link GitObject} record by ID.
	 *
	 * @param id - Identifier of the object to retrieve.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns The validated {@link GitObject} record, or `null` if not found.
	 * @throws {DatabaseError} If the stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async get(id: ObjectId, transaction?: Transaction): Promise<GitObject | null> {
		const row = await this.withTransaction('readonly', transaction, (tx) =>
			wrapDatabaseError(tx.objectStore(this.storeName).get(id), `Failed to get object "${id}"`)
		);
		if (row === undefined) {
			return null;
		}
		return this.parseRecord(row, id);
	}

	/**
	 * Retrieves a batch of {@link GitObject} records by IDs.
	 *
	 * @param ids - Identifiers of the objects to retrieve.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns A map of {@link ObjectId} to validated {@link GitObject} records for matching objects found (missing IDs are omitted).
	 * @throws {ValidationError} If the number of unique `ids` exceeds {@link MAX_BATCH_SIZE}.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async getMany(ids: ObjectId[], transaction?: Transaction): Promise<Map<ObjectId, GitObject>> {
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
				uniqueIds.map((id) => wrapDatabaseError(store.get(id), `Failed to get object "${id}"`))
			);
		});

		const result = new Map<ObjectId, GitObject>();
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
	 * Deletes an unreferenced {@link GitObject} record by ID.
	 *
	 * Intended only for garbage collection; normal workflows should delete
	 * or move refs and let GC reclaim unreachable objects.
	 *
	 * @param id - Identifier of the object to delete.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, or the IndexedDB delete fails.
	 */
	async delete(id: ObjectId, transaction?: Transaction<'readwrite'>): Promise<void> {
		await this.withTransaction('readwrite', transaction, (tx) =>
			wrapDatabaseError(
				tx.objectStore(this.storeName).delete(id),
				`Failed to delete object "${id}"`
			)
		);
	}
}

/** Returns whether two {@link GitObject} records have identical types and data/entries payloads. */
function objectsEqual(a: GitObject, b: GitObject): boolean {
	if (a.id !== b.id) return false;

	switch (a.type) {
		case 'tree':
			return b.type === 'tree' && treeEntriesEqual(a.entries, b.entries);
		case 'json':
			return b.type === 'json' && jsonValuesEqual(a.data, b.data);
		default: {
			const _exhaustive: never = a;
			return _exhaustive;
		}
	}
}

/** Returns whether two tree entry maps have identical entry names, kinds, and target IDs. */
function treeEntriesEqual(a: Record<string, TreeEntry>, b: Record<string, TreeEntry>): boolean {
	const aKeys = Object.keys(a);
	if (aKeys.length !== Object.keys(b).length) {
		return false;
	}

	for (const key of aKeys) {
		if (!Object.hasOwn(b, key)) {
			return false;
		}
		const aEntry = a[key];
		const bEntry = b[key];
		if (aEntry.kind !== bEntry.kind || aEntry.id !== bEntry.id) {
			return false;
		}
	}

	return true;
}

/** Returns whether two JSON-compatible values are structurally equal. */
function jsonValuesEqual(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) {
		return true;
	}

	if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
		return false;
	}

	if (Array.isArray(a) || Array.isArray(b)) {
		return (
			Array.isArray(a) &&
			Array.isArray(b) &&
			a.length === b.length &&
			a.every((item, index) => jsonValuesEqual(item, b[index]))
		);
	}

	const aObj = a as Record<string, unknown>;
	const bObj = b as Record<string, unknown>;
	const aKeys = Object.keys(aObj);

	if (aKeys.length !== Object.keys(bObj).length) {
		return false;
	}

	return aKeys.every((key) => Object.hasOwn(bObj, key) && jsonValuesEqual(aObj[key], bObj[key]));
}
