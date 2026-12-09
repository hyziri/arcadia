/**
 * Base IndexedDB repository for store-backed domain records.
 *
 * Provides subclasses with store-scoped transaction management, input schema
 * validation, and stored-row validation at the persistence boundary.
 */

import type { StoreNames } from 'idb';
import * as v from 'valibot';

import {
	withTransaction,
	type ArcadiaDbSchema,
	type Database,
	type Transaction,
	type TransactionMode
} from '#lib/db';
import { DatabaseError, summarizeIssues, ValidationError } from '#lib/error';

/**
 * Abstract base class for IndexedDB repositories operating on a single object store.
 *
 * Encapsulates transaction management and Valibot schema enforcement at the storage
 * boundary for a specific {@link ArcadiaDbSchema} store.
 *
 * @typeParam StoreName - Object store name in {@link ArcadiaDbSchema} managed by the repository.
 */
export abstract class BaseRepository<StoreName extends StoreNames<ArcadiaDbSchema>> {
	readonly #db: Database;
	readonly #storeName: StoreName;
	readonly #schema: v.GenericSchema<unknown, ArcadiaDbSchema[StoreName]['value']>;
	readonly #entityName: string;

	/**
	 * Creates a new {@link BaseRepository} bound to the given database and object store.
	 *
	 * @param db - Open IndexedDB database instance.
	 * @param storeName - Object store name managed by this repository.
	 * @param schema - Valibot schema used to validate records at the storage boundary.
	 * @param entityName - Human-readable entity name used in validation and database error messages.
	 */
	constructor(
		db: Database,
		storeName: StoreName,
		schema: v.GenericSchema<unknown, ArcadiaDbSchema[StoreName]['value']>,
		entityName: string
	) {
		this.#db = db;
		this.#storeName = storeName;
		this.#schema = schema;
		this.#entityName = entityName;
	}

	/**
	 * Name of the IndexedDB object store managed by this repository.
	 */
	protected get storeName(): StoreName {
		return this.#storeName;
	}

	/**
	 * Runs an atomic unit of work inside an IndexedDB transaction scoped to {@link storeName}.
	 *
	 * When an existing `transaction` is supplied, it is validated for the required
	 * `mode` and store and reused directly without creating a new transaction.
	 *
	 * @param mode - Transaction mode (`'readonly'` or `'readwrite'`).
	 * @param transaction - Optional existing transaction to reuse instead of opening a new one.
	 * @param work - Synchronous or IDB-request-only callback using the transaction.
	 * @returns The value returned by `work` after the transaction commits (or once `work` resolves when reusing `transaction`).
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, or if the transaction fails or aborts.
	 */
	protected withTransaction<
		T,
		Mode extends TransactionMode,
		TxStore extends StoreNames<ArcadiaDbSchema> = StoreName,
		TxMode extends TransactionMode = Mode
	>(
		mode: Mode,
		transaction: Transaction<TxMode, TxStore> | undefined,
		work: (tx: Transaction<Mode, StoreName>) => Promise<T> | T
	): Promise<T> {
		return withTransaction(this.#db, this.#storeName, mode, transaction, work);
	}

	/**
	 * Validates a record against the repository schema before writing to IndexedDB.
	 *
	 * @param record - Record to validate.
	 * @returns The validated record output from the schema.
	 * @throws {ValidationError} If `record` fails schema validation.
	 */
	protected validate(
		record: ArcadiaDbSchema[StoreName]['value']
	): ArcadiaDbSchema[StoreName]['value'] {
		const result = v.safeParse(this.#schema, record);
		if (!result.success) {
			throw new ValidationError(`Invalid ${this.#entityName} record`, {
				cause: summarizeIssues(result.issues)
			});
		}
		return result.output;
	}

	/**
	 * Parses and validates a raw row read from IndexedDB against the repository schema.
	 *
	 * @param row - Raw value retrieved from the object store.
	 * @param keyContext - Key or identifier context included in error messages on schema drift.
	 * @returns The validated record output from the schema.
	 * @throws {DatabaseError} If `row` fails schema validation.
	 */
	protected parseRecord(row: unknown, keyContext: string): ArcadiaDbSchema[StoreName]['value'] {
		const result = v.safeParse(this.#schema, row);
		if (!result.success) {
			throw new DatabaseError(
				`Corrupt ${this.#entityName} record in "${this.#storeName}" (${keyContext})`,
				{ cause: summarizeIssues(result.issues) }
			);
		}
		return result.output;
	}
}
