/**
 * IndexedDB transaction lifecycle helpers for atomic store operations.
 *
 * `withTransaction` wraps `IDBDatabase.transaction` in a promise that resolves only
 * when the transaction commits (`oncomplete`) and aborts on callback errors. When an
 * existing `Transaction` is passed, it validates the required mode and object stores
 * and reuses it without creating a new transaction.
 *
 * Keep callbacks synchronous or limited to IndexedDB requests—awaiting non-IDB
 * async operations (such as `fetch` or `crypto.subtle`) causes IndexedDB to
 * auto-commit and throw `TransactionInactiveError`.
 *
 * @example
 * ```ts
 * import { DbStore, withTransaction, wrapDatabaseError, type Database, type Transaction } from '#lib/db';
 * import type { Repo } from '#lib/model';
 *
 * async function saveRepo(
 * 	db: Database,
 * 	repo: Repo,
 * 	transaction?: Transaction<'readwrite'>
 * ) {
 * 	return withTransaction(db, DbStore.Repos, 'readwrite', transaction ?? null, (tx) =>
 * 		wrapDatabaseError(
 * 			tx.objectStore(DbStore.Repos).put(repo),
 * 			`Failed to save repo "${repo.id}"`
 * 		)
 * 	);
 * }
 * ```
 */

import type { IDBPTransaction, StoreNames } from 'idb';

import { AppError, DatabaseError, TransactionError } from '#lib/error';

import type { ArcadiaDbSchema } from './schema';
import type { Database } from './database';

export type TransactionMode = 'readonly' | 'readwrite';
export type Transaction<
	Mode extends TransactionMode = TransactionMode,
	StoreName extends StoreNames<ArcadiaDbSchema> = StoreNames<ArcadiaDbSchema>
> = IDBPTransaction<ArcadiaDbSchema, StoreName[], Mode>;

/**
 * Runs an atomic unit of work inside an IndexedDB transaction.
 *
 * When an existing `transaction` is supplied, it is validated for the required
 * `mode` and `storeNames` and reused directly without creating or committing a
 * new transaction.
 *
 * All IDB requests inside `work` must be scheduled without awaiting non-IDB
 * async operations (such as `crypto.subtle.digest` or `fetch`), or IndexedDB
 * will auto-commit and throw `TransactionInactiveError`.
 *
 * @param db - Open IndexedDB database instance.
 * @param storeNames - Object stores locked by the transaction.
 * @param mode - Transaction mode (`'readonly'` or `'readwrite'`).
 * @param transaction - Optional caller-owned transaction to use instead of opening a new one.
 * @param work - Synchronous or IDB-request-only callback using the transaction.
 * @returns The value returned by `work` after the transaction commits (or once `work` resolves when reusing `transaction`).
 * @throws {TransactionError} If a supplied `transaction` lacks the required mode or stores.
 * @throws {DatabaseError} If the transaction fails or aborts.
 */
export async function withTransaction<
	T,
	StoreName extends StoreNames<ArcadiaDbSchema>,
	Mode extends TransactionMode,
	TxStore extends StoreNames<ArcadiaDbSchema> = StoreName,
	TxMode extends TransactionMode = Mode
>(
	db: Database,
	storeNames: StoreName | StoreName[],
	mode: Mode,
	transaction: Transaction<TxMode, TxStore> | null,
	work: (tx: Transaction<Mode, StoreName>) => Promise<T> | T
): Promise<T> {
	const stores: StoreName[] = Array.isArray(storeNames) ? storeNames : [storeNames];

	if (transaction) {
		if (mode === 'readwrite' && transaction.mode !== 'readwrite') {
			throw new TransactionError('Supplied transaction must be opened in readwrite mode');
		}
		const storeNamesList: DOMStringList = transaction.objectStoreNames;
		for (const store of stores) {
			if (!storeNamesList.contains(store)) {
				throw new TransactionError(
					`Supplied transaction does not contain required store (${store})`
				);
			}
		}
		// Safe: mode and required store membership were verified above.
		return await work(transaction as unknown as Transaction<Mode, StoreName>);
	}

	const tx = db.transaction(stores, mode);
	const done = tx.done;

	try {
		const result = await work(tx);
		await done;
		return result;
	} catch (err) {
		try {
			tx.abort();
		} catch {
			// Transaction may already be finished/inactive.
		}
		// Ensure `tx.done` rejection is observed so IndexDB doesn't throw an unhandled rejection.
		await done.catch(() => {});
		throw err instanceof AppError
			? err
			: new DatabaseError('IndexedDB transaction failed', { cause: err });
	}
}

/**
 * Awaits a database operation and wraps non-application errors in a {@link DatabaseError}.
 *
 * Existing {@link AppError} instances are rethrown unchanged; all other thrown values
 * are wrapped with the provided `message` and attached as the error `cause`.
 *
 * @param promise - Promise representing the database operation to await.
 * @param message - Error message used if a non-`AppError` rejection is caught.
 * @returns The resolved value of `promise`.
 * @throws {AppError} Rethrows any `AppError` rejected by `promise` without wrapping.
 * @throws {DatabaseError} If `promise` rejects with a non-`AppError` value.
 */
export async function wrapDatabaseError<T>(promise: Promise<T>, message: string): Promise<T> {
	try {
		return await promise;
	} catch (error) {
		if (error instanceof AppError) {
			throw error;
		}
		throw new DatabaseError(message, { cause: error });
	}
}
