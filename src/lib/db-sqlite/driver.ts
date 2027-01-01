/**
 * Platform-agnostic SQLite driver contracts.
 *
 * Defines the narrow execution and transaction interfaces implemented by
 * platform adapters (Web `sqlite-wasm`, Tauri, Capacitor) and consumed by
 * migrations, transaction helpers, and repositories.
 */

/** Soft threshold (ms) after which an SQLite operation logs a slow-operation warning. */
export const SQLITE_SLOW_OP_WARN_MS = 250;

/** Hard timeout (ms) after which an active SQLite transaction aborts. */
export const SQLITE_OP_TIMEOUT_MS = 5_000;

/** Primitive parameter value supported by SQLite bindings. */
export type SqlValue = string | number | bigint | Uint8Array | null;

/** Metadata returned by a mutating SQL statement. */
export interface ExecuteResult {
	/** Number of rows inserted, updated, or deleted by the statement. */
	changes: number;
	/** Row ID of the most recent successful `INSERT`, if applicable. */
	lastInsertRowid: number | bigint;
}

/**
 * Narrow SQL execution surface shared by database connections and active transactions.
 *
 * Implementations bind positional (`?`) parameters and return typed row objects
 * from `SELECT` queries.
 */
export interface SqliteExecutor {
	/**
	 * Executes a non-query SQL statement (such as `INSERT`, `UPDATE`, `DELETE`, or DDL).
	 *
	 * @param sql - Parameterized SQL statement.
	 * @param params - Positional parameter bindings.
	 * @param signal - Optional abort signal to cancel the operation before execution starts.
	 * @returns Mutation metadata for the executed statement.
	 * @throws {DatabaseError} If statement preparation, execution, or aborting fails.
	 */
	execute(
		this: void,
		sql: string,
		params?: readonly SqlValue[],
		signal?: AbortSignal
	): Promise<ExecuteResult>;

	/**
	 * Executes a parameterized non-query SQL statement once per parameter set using
	 * a single prepared statement.
	 *
	 * Callers should keep `paramSets` bounded (e.g., `MAX_BATCH_SIZE`) so the
	 * synchronous worker loop stays below {@link SQLITE_SLOW_OP_WARN_MS}.
	 *
	 * @param sql - Parameterized SQL statement.
	 * @param paramSets - Array of positional parameter bindings to execute sequentially.
	 * @param signal - Optional abort signal to cancel the operation before execution starts.
	 * @returns Aggregated mutation metadata (`changes` summed across all parameter sets).
	 * @throws {DatabaseError} If statement preparation, execution, or aborting fails.
	 */
	executeMany(
		this: void,
		sql: string,
		paramSets: readonly (readonly SqlValue[])[],
		signal?: AbortSignal
	): Promise<ExecuteResult>;

	/**
	 * Executes a `SELECT` query and returns all matching rows.
	 *
	 * @param sql - Parameterized `SELECT` statement.
	 * @param params - Positional parameter bindings.
	 * @param signal - Optional abort signal to cancel the operation before execution starts.
	 * @returns Array of matched rows typed as `Row`.
	 * @throws {DatabaseError} If statement preparation, execution, or aborting fails.
	 */
	select<Row extends object>(
		this: void,
		sql: string,
		params?: readonly SqlValue[],
		signal?: AbortSignal
	): Promise<Row[]>;
}

/**
 * Open SQLite database connection with serialized transaction support.
 *
 * Platform adapters implement this interface so `database.ts`, `migrations/`,
 * `transaction.ts`, and repositories remain completely platform-agnostic.
 */
export interface SqliteDriver extends SqliteExecutor {
	/**
	 * Runs `work` inside an exclusive, serialized database transaction.
	 *
	 * Adapters must ensure concurrent callers (including across browser tabs when
	 * using a `SharedWorker`) cannot interleave `BEGIN`/`COMMIT` statements, and
	 * must roll back on any thrown error before rethrowing.
	 *
	 * @param work - Async callback receiving a transaction-scoped {@link SqliteExecutor}.
	 * @param signal - Optional abort signal triggered if the caller times out while waiting.
	 * @returns The value resolved by `work` after the transaction commits.
	 * @throws {DatabaseError} If opening, committing, or rolling back the transaction fails.
	 */
	transaction<T>(
		this: void,
		work: (tx: SqliteExecutor) => Promise<T>,
		signal?: AbortSignal
	): Promise<T>;

	/**
	 * Closes the underlying database connection or worker channel.
	 *
	 * @throws {DatabaseError} If closing the connection fails.
	 */
	close(this: void): Promise<void>;
}
