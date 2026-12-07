/**
 * IndexedDB transaction lifecycle helpers.
 *
 * Wraps `IDBDatabase.transaction` in a promise that resolves only when the
 * transaction commits (`oncomplete`) and aborts on callback errors.
 */

import { AppError, DatabaseError } from '#lib/error';

/**
 * Runs an atomic unit of work inside an IndexedDB transaction.
 *
 * All IDB requests inside `work` must be scheduled without awaiting non-IDB
 * async operations (such as `crypto.subtle.digest` or `fetch`), or IndexedDB
 * will auto-commit and throw `TransactionInactiveError`.
 *
 * @param db - Open IndexedDB database instance.
 * @param storeNames - Object stores locked by the transaction.
 * @param mode - Transaction mode (`'readonly'` or `'readwrite'`).
 * @param work - Synchronous or IDB-request-only callback using the transaction.
 * @returns The value returned by `work` after the transaction commits.
 */
export function withTransaction<T>(
	db: IDBDatabase,
	storeNames: string | string[],
	mode: IDBTransactionMode,
	work: (tx: IDBTransaction) => Promise<T> | T
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const tx = db.transaction(storeNames, mode);
		let result: T;
		let settled = false;

		tx.oncomplete = () => {
			if (!settled) {
				settled = true;
				resolve(result);
			}
		};

		tx.onerror = () => {
			if (!settled) {
				settled = true;
				reject(
					new DatabaseError('IndexedDB transaction failed', {
						cause: tx.error ?? undefined
					})
				);
			}
		};

		tx.onabort = () => {
			if (!settled) {
				settled = true;
				reject(
					new DatabaseError('IndexedDB transaction aborted', {
						cause: tx.error ?? undefined
					})
				);
			}
		};

		Promise.resolve()
			.then(() => work(tx))
			.then(
				(value) => {
					result = value;
				},
				(err) => {
					if (!settled) {
						settled = true;
						try {
							tx.abort();
						} catch {
							// Transaction may already be finished/inactive.
						}
						reject(
							err instanceof AppError
								? err
								: new DatabaseError('IndexedDB transaction failed', { cause: err })
						);
					}
				}
			);
	});
}
