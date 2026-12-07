/**
 * Shared IndexedDB test helpers for browser-based integration tests.
 *
 * Provides isolated database setup, teardown, and direct record inspection
 * utilities so tests can verify persisted state independently of production
 * repositories.
 */

/**
 * Opens an isolated IndexedDB database and creates object stores keyed by `'id'`.
 *
 * @param name - Unique database name for the test case.
 * @param storeNames - Object store names to create on initial upgrade.
 * @returns The opened IndexedDB connection.
 */
export function openTestDb(name: string, storeNames: readonly string[]): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(name, 1);
		request.onupgradeneeded = () => {
			for (const storeName of storeNames) {
				request.result.createObjectStore(storeName, { keyPath: 'id' });
			}
		};
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error ?? new Error('Failed to open test db'));
	});
}

/**
 * Deletes a test IndexedDB database after its connections are closed.
 *
 * @param name - Database name to remove.
 */
export function deleteTestDb(name: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.deleteDatabase(name);
		request.onsuccess = () => resolve();
		request.onerror = () => reject(request.error ?? new Error('Failed to delete db'));
	});
}

/**
 * Reads a single record directly from an IndexedDB store for test assertions.
 *
 * @param database - Open IndexedDB connection.
 * @param store - Object store name to query.
 * @param key - Primary key of the record to retrieve.
 * @returns The stored record, or `undefined` if no matching key exists.
 */
export function getRecord<T>(
	database: IDBDatabase,
	store: string,
	key: string
): Promise<T | undefined> {
	return new Promise((resolve, reject) => {
		const tx = database.transaction(store, 'readonly');
		const req = tx.objectStore(store).get(key);
		req.onsuccess = () => resolve(req.result as T | undefined);
		req.onerror = () => reject(req.error ?? new Error('failed to read test record'));
	});
}
