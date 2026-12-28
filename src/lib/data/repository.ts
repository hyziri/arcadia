/**
 * Base IndexedDB repository for store-backed domain records.
 *
 * Provides subclasses with store-scoped transaction management, input schema
 * validation, and stored-row validation at the persistence boundary.
 */

import type { StoreKey, StoreNames, StoreValue } from 'idb';
import * as v from 'valibot';

import {
	withTransaction,
	wrapDatabaseError,
	type ArcadiaDbSchema,
	type Database,
	type Transaction,
	type TransactionMode
} from '#lib/db';
import {
	CorruptRecordError,
	DatabaseError,
	NotFoundError,
	summarizeIssues,
	ValidationError
} from '#lib/error';

/** Maximum records that can be retrieved or created in a single repository batch. */
export const MAX_BATCH_SIZE = 100;

/**
 * Abstract base class for IndexedDB repositories operating on a single object store.
 *
 * Encapsulates transaction management and Valibot schema enforcement at the storage
 * boundary for a specific {@link ArcadiaDbSchema} store.
 *
 * @typeParam StoreName - Object store name in {@link ArcadiaDbSchema} managed by the repository.
 * @typeParam Key - Primary key type for `StoreName` in {@link ArcadiaDbSchema}.
 * @typeParam Value - Record value type for `StoreName` in {@link ArcadiaDbSchema}.
 */
export abstract class BaseRepository<
	StoreName extends StoreNames<ArcadiaDbSchema>,
	Key extends StoreKey<ArcadiaDbSchema, StoreName> = StoreKey<ArcadiaDbSchema, StoreName>,
	Value extends StoreValue<ArcadiaDbSchema, StoreName> = StoreValue<ArcadiaDbSchema, StoreName>
> {
	readonly #db: Database;
	readonly #storeName: StoreName;
	readonly #schema: v.GenericSchema<unknown, Value>;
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
		schema: v.GenericSchema<unknown, Value>,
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
	 * Persists a new record.
	 *
	 * @param record - Record to create.
	 * @param key - Primary key of the record to create.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @param keyContext - Key or identifier context included in error messages (defaults to `String(key)`).
	 * @returns The validated record that was persisted.
	 * @throws {ValidationError} If `record` fails schema validation.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, or the IndexedDB write fails (for example, on a duplicate key).
	 */
	protected async createRecord(
		record: Value,
		key: Key,
		transaction?: Transaction<'readwrite'>,
		keyContext = String(key)
	): Promise<Value> {
		const validated = this.validate(record);
		await this.withTransaction('readwrite', transaction, (tx) =>
			wrapDatabaseError(
				tx.objectStore(this.#storeName).add(validated),
				`Failed to create ${this.#entityName} (${keyContext})`
			)
		);
		return validated;
	}

	/**
	 * Persists a new record, or returns the existing record if one with the same key already exists.
	 *
	 * @param record - Record to create.
	 * @param key - Primary key of the record to create.
	 * @param isEqual - Predicate comparing an existing record with the validated input on key collision.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @param keyContext - Key or identifier context included in error messages (defaults to `String(key)`).
	 * @returns The newly persisted or existing validated record.
	 * @throws {ValidationError} If `record` fails schema validation.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, a stored record fails schema validation, an existing record has different data, or the IndexedDB operation fails.
	 */
	protected async createIdempotentRecord(
		record: Value,
		key: Key,
		isEqual: (a: Value, b: Value) => boolean,
		transaction?: Transaction<'readwrite'>,
		keyContext = String(key)
	): Promise<Value> {
		const validated = this.validate(record);

		return this.withTransaction('readwrite', transaction, async (tx) => {
			const store = tx.objectStore(this.#storeName);
			const existing = await wrapDatabaseError(
				store.get(key),
				`Failed to get ${this.#entityName} (${keyContext})`
			);

			if (existing === undefined) {
				await wrapDatabaseError(
					store.add(validated),
					`Failed to create ${this.#entityName} (${keyContext})`
				);
				return validated;
			}

			const existingRecord = this.parseRecord(existing, keyContext);

			if (!isEqual(existingRecord, validated)) {
				throw new DatabaseError(
					`${this.#entityName} (${keyContext}) already exists with different data`
				);
			}

			return existingRecord;
		});
	}

	/**
	 * Persists a batch of records idempotently within a single transaction, returning existing
	 * matching records when a key already exists.
	 *
	 * @param records - Records to persist.
	 * @param getKey - Extracts the primary key from each validated record.
	 * @param isEqual - Predicate comparing an existing or in-batch duplicate record with the validated input on key collision.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @param formatKey - Formatter for key context included in error messages (defaults to `String`).
	 * @returns A map of keys to persisted or existing validated records.
	 * @throws {ValidationError} If any record fails schema validation, duplicate keys in `records` conflict, or unique record count exceeds {@link MAX_BATCH_SIZE}.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, a stored record fails schema validation, an existing record has different data, or the IndexedDB operation fails.
	 */
	protected async createManyIdempotentRecords(
		records: Value[],
		getKey: (record: Value) => Key,
		isEqual: (a: Value, b: Value) => boolean,
		transaction?: Transaction<'readwrite'>,
		formatKey: (key: Key) => string = String
	): Promise<Map<Key, Value>> {
		const validated = records.map((record) => this.validate(record));
		const uniqueByKey = new Map<Key, Value>();

		for (const record of validated) {
			const key = getKey(record);
			const existingInBatch = uniqueByKey.get(key);
			if (existingInBatch !== undefined) {
				if (!isEqual(existingInBatch, record)) {
					throw new ValidationError(
						`Duplicate ${this.#entityName} (${formatKey(key)}) in batch has different data`
					);
				}
				continue;
			}
			uniqueByKey.set(key, record);
		}

		if (uniqueByKey.size > MAX_BATCH_SIZE) {
			throw new ValidationError(
				`Batch size must not exceed ${MAX_BATCH_SIZE}, got ${uniqueByKey.size}`
			);
		}
		if (uniqueByKey.size === 0 && !transaction) {
			return new Map();
		}

		const entries = [...uniqueByKey.entries()];
		return this.withTransaction('readwrite', transaction, async (tx) => {
			const store = tx.objectStore(this.#storeName);
			const result = new Map<Key, Value>();

			const existingRows = await Promise.all(
				entries.map(([key]) =>
					wrapDatabaseError(
						store.get(key),
						`Failed to get ${this.#entityName} (${formatKey(key)})`
					)
				)
			);

			await Promise.all(
				entries.map(async ([key, record], index) => {
					const existing = existingRows[index];
					if (existing === undefined) {
						await wrapDatabaseError(
							store.add(record),
							`Failed to create ${this.#entityName} (${formatKey(key)})`
						);
						result.set(key, record);
						return;
					}

					const keyContext = formatKey(key);
					const existingRecord = this.parseRecord(existing, keyContext);
					if (!isEqual(existingRecord, record)) {
						throw new DatabaseError(
							`${this.#entityName} (${keyContext}) already exists with different data`
						);
					}
					result.set(key, existingRecord);
				})
			);

			return result;
		});
	}

	/**
	 * Retrieves a record by its primary key.
	 *
	 * @param key - Primary key of the record to retrieve.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @param keyContext - Key or identifier context included in error messages (defaults to `String(key)`).
	 * @returns The validated record, or `null` if not found.
	 * @throws {DatabaseError} If the stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	protected async getRecord(
		key: Key,
		transaction?: Transaction,
		keyContext = String(key)
	): Promise<Value | null> {
		const row = await this.withTransaction('readonly', transaction, (tx) =>
			wrapDatabaseError(
				tx.objectStore(this.#storeName).get(key),
				`Failed to get ${this.#entityName} (${keyContext})`
			)
		);
		if (row === undefined) {
			return null;
		}
		return this.parseRecord(row, keyContext);
	}

	/**
	 * Retrieves a batch of records by their primary keys.
	 *
	 * @param keys - Primary keys of the records to retrieve.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @param formatKey - Formatter for key context included in error messages (defaults to `String`).
	 * @returns A map of keys to validated entries for matching records found (missing keys are omitted).
	 * @throws {ValidationError} If the number of unique `keys` exceeds {@link MAX_BATCH_SIZE}.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	protected async getManyRecords(
		keys: Key[],
		transaction?: Transaction,
		formatKey: (key: Key) => string = String
	): Promise<Map<Key, Value>> {
		const uniqueKeys = [...new Set(keys)];
		if (uniqueKeys.length > MAX_BATCH_SIZE) {
			throw new ValidationError(
				`Batch size must not exceed ${MAX_BATCH_SIZE}, got ${uniqueKeys.length}`
			);
		}
		if (uniqueKeys.length === 0 && !transaction) {
			return new Map();
		}

		const rows = await this.withTransaction('readonly', transaction, (tx) => {
			const store = tx.objectStore(this.#storeName);
			return Promise.all(
				uniqueKeys.map((key) =>
					wrapDatabaseError(
						store.get(key),
						`Failed to get ${this.#entityName} (${formatKey(key)})`
					)
				)
			);
		});

		const result = new Map<Key, Value>();
		for (let i = 0; i < uniqueKeys.length; i++) {
			const row = rows[i];
			if (row !== undefined) {
				const key = uniqueKeys[i];
				result.set(key, this.parseRecord(row, formatKey(key)));
			}
		}

		return result;
	}

	/**
	 * Checks existence of a batch of records by their primary keys.
	 *
	 * @param keys - Primary keys of the records to check.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @param formatKey - Formatter for key context included in error messages (defaults to `String`).
	 * @returns A set of keys for matching records found in the store (missing keys are omitted).
	 * @throws {ValidationError} If the number of unique `keys` exceeds {@link MAX_BATCH_SIZE}.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	protected async existsManyRecords(
		keys: Key[],
		transaction?: Transaction,
		formatKey: (key: Key) => string = String
	): Promise<Set<Key>> {
		const uniqueKeys = [...new Set(keys)];
		if (uniqueKeys.length > MAX_BATCH_SIZE) {
			throw new ValidationError(
				`Batch size must not exceed ${MAX_BATCH_SIZE}, got ${uniqueKeys.length}`
			);
		}
		if (uniqueKeys.length === 0 && !transaction) {
			return new Set();
		}

		const foundKeys = await this.withTransaction('readonly', transaction, (tx) => {
			const store = tx.objectStore(this.#storeName);
			return Promise.all(
				uniqueKeys.map((key) =>
					wrapDatabaseError(
						store.getKey(key),
						`Failed to check existence of ${this.#entityName} (${formatKey(key)})`
					)
				)
			);
		});

		const result = new Set<Key>();
		for (let i = 0; i < uniqueKeys.length; i++) {
			if (foundKeys[i] !== undefined) {
				result.add(uniqueKeys[i]);
			}
		}

		return result;
	}

	/**
	 * Updates an existing record.
	 *
	 * @param key - Primary key of the record to update.
	 * @param patch - Partial record fields to merge into the existing record.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @param keyContext - Key or identifier context included in error messages (defaults to `String(key)`).
	 * @returns The validated record that was updated.
	 * @throws {ValidationError} If `patch` is empty or the merged record fails schema validation.
	 * @throws {NotFoundError} If no existing record is found.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, the stored row is corrupt, or the IndexedDB write fails.
	 */
	protected async updateRecord(
		key: Key,
		patch: Partial<Value>,
		transaction?: Transaction<'readwrite'>,
		keyContext = String(key)
	): Promise<Value> {
		if (Object.keys(patch).length === 0) {
			throw new ValidationError(
				`Update patch for ${this.#entityName} (${keyContext}) cannot be empty`
			);
		}

		return this.withTransaction('readwrite', transaction, async (tx) => {
			const store = tx.objectStore(this.#storeName);
			const existing = await wrapDatabaseError(
				store.get(key),
				`Failed to get ${this.#entityName} (${keyContext})`
			);
			if (existing === undefined) {
				throw new NotFoundError(`${this.#entityName} (${keyContext}) not found`);
			}

			const existingRecord = this.parseRecord(existing, keyContext);
			const updated = this.validate({ ...existingRecord, ...patch });

			await wrapDatabaseError(
				store.put(updated),
				`Failed to update ${this.#entityName} (${keyContext})`
			);
			return updated;
		});
	}

	/**
	 * Deletes a record by its primary key.
	 *
	 * @param key - Primary key of the record to delete.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @param keyContext - Key or identifier context included in error messages (defaults to `String(key)`).
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or store, or the IndexedDB delete fails.
	 */
	protected async deleteRecord(
		key: Key,
		transaction?: Transaction<'readwrite'>,
		keyContext = String(key)
	): Promise<void> {
		await this.withTransaction('readwrite', transaction, (tx) =>
			wrapDatabaseError(
				tx.objectStore(this.#storeName).delete(key),
				`Failed to delete ${this.#entityName} (${keyContext})`
			)
		);
	}

	/**
	 * Runs an atomic unit of work inside an IndexedDB transaction scoped to {@link storeName}.
	 *
	 * When an existing `transaction` is supplied, it is validated for the required
	 * `mode` and store and reused directly without creating a new transaction.
	 *
	 * @param mode - Transaction mode (`'readonly'` or `'readwrite'`).
	 * @param transaction - Optional caller-owned transaction to use instead of opening a new one.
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
		transaction: Transaction<TxMode, TxStore> | null | undefined,
		work: (tx: Transaction<Mode, StoreName>) => Promise<T> | T
	): Promise<T> {
		return withTransaction(this.#db, this.#storeName, mode, transaction ?? null, work);
	}

	/**
	 * Validates a record against the repository schema before writing to IndexedDB.
	 *
	 * @param record - Record to validate.
	 * @returns The validated record output from the schema.
	 * @throws {ValidationError} If `record` fails schema validation.
	 */
	protected validate(record: Value): Value {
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
	 * @throws {CorruptRecordError} If `row` fails schema validation.
	 */
	protected parseRecord(row: unknown, keyContext: string): Value {
		const result = v.safeParse(this.#schema, row);
		if (!result.success) {
			throw new CorruptRecordError(
				`Corrupt ${this.#entityName} record in (${this.#storeName}) (${keyContext})`,
				{ cause: summarizeIssues(result.issues) }
			);
		}
		return result.output;
	}
}
