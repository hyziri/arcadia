/**
 * SQLite transaction lifecycle helpers for atomic repository and service operations.
 *
 * `withTransaction` delegates to {@link SqliteDriver.transaction} to run work
 * inside an exclusive, serialized transaction that commits on completion and
 * rolls back on error. When an existing {@link Transaction} is supplied, it
 * validates the required mode and reuses it without opening a new transaction.
 *
 * @example
 * ```ts
 * import { withTransaction, type Database, type Transaction } from '#lib/db-sqlite';
 *
 * async function saveRepo(db: Database, id: string, transaction?: Transaction<'readwrite'>) {
 * 	return withTransaction(db, 'readwrite', transaction, (tx) =>
 * 		tx.executor.execute('INSERT INTO git_repo (id, head_ref, created_at, updated_at) VALUES (?, NULL, ?, ?)', [id, 0, 0])
 * 	);
 * }
 * ```
 */

import { AppError, DatabaseError, TransactionError } from '#lib/error';

import type { Database } from './database';
import type { SqliteExecutor } from './driver';

/** Access mode requested for a SQLite transaction. */
export type TransactionMode = 'readonly' | 'readwrite';

/** Active SQLite transaction handle carrying its mode and scoped executor. */
export interface Transaction<Mode extends TransactionMode = TransactionMode> {
	readonly mode: Mode;
	readonly executor: SqliteExecutor;
}

/**
 * Runs an atomic unit of work inside a serialized SQLite transaction.
 *
 * When an existing `transaction` is supplied, its `mode` is validated and it is
 * reused directly without opening or committing a new transaction.
 *
 * @param db - Open SQLite database driver.
 * @param mode - Required transaction mode (`'readonly'` or `'readwrite'`).
 * @param transaction - Optional caller-owned transaction to reuse.
 * @param work - Async callback receiving the active {@link Transaction}.
 * @param signal - Optional abort signal forwarded when opening a new transaction.
 * @returns The value resolved by `work` after the transaction commits (or once `work` resolves when reusing `transaction`).
 * @throws {TransactionError} If a supplied `'readonly'` transaction is passed for `'readwrite'` work or the transaction times out/aborts.
 * @throws {DatabaseError} If opening, executing, or committing the transaction fails.
 */
export async function withTransaction<T, Mode extends TransactionMode>(
	db: Database,
	mode: Mode,
	transaction: Transaction<TransactionMode> | undefined,
	work: (tx: Transaction<Mode>) => Promise<T>,
	signal?: AbortSignal
): Promise<T> {
	if (transaction !== undefined && mode === 'readwrite' && transaction.mode === 'readonly') {
		throw new TransactionError('Cannot run readwrite work in a readonly transaction');
	}

	try {
		if (transaction !== undefined) {
			return await work(transaction as Transaction<Mode>);
		}

		return await db.transaction((executor) => work({ mode, executor }), signal);
	} catch (error) {
		if (error instanceof AppError) {
			throw error;
		}
		throw new DatabaseError('SQLite transaction failed', { cause: error });
	}
}
