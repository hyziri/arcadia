/**
 * Isolated IndexedDB setup and teardown helpers for tests.
 *
 * Creates uniquely named test databases with the application's schema
 * migrations applied and provides cleanup helpers to close and delete them.
 *
 * @example
 * ```ts
 * import { afterEach, beforeEach } from 'vitest';
 *
 * import { createTestDb, type TestDb } from '../common';
 *
 * let testDb: TestDb;
 *
 * beforeEach(async () => {
 *     testDb = await createTestDb('arcadia-<suite>-test');
 * });
 *
 * afterEach(async () => {
 *     await testDb.cleanup();
 * });
 * ```
 */

import { openDB } from 'idb';

import { type ArcadiaDbSchema, type Database } from '#lib/db';

import { DATABASE_VERSION } from '../../src/lib/db/database';
import { runMigrations } from '../../src/lib/db/migrations';

/** Handle to an isolated test IndexedDB database and its teardown helper. */
export interface TestDb {
	/** Open IndexedDB database instance for the test. */
	db: Database;
	/** Closes the database connection and deletes the underlying test database. */
	cleanup: () => Promise<void>;
}

/**
 * Opens an isolated test IndexedDB database using the application's migrations.
 *
 * @param prefix - Name prefix to identify test suite.
 */
export async function createTestDb(prefix: string): Promise<TestDb> {
	const name = `${prefix}-${crypto.randomUUID()}`;
	const db = await openDB<ArcadiaDbSchema>(name, DATABASE_VERSION, {
		upgrade(database, oldVersion, newVersion, transaction) {
			runMigrations(oldVersion, newVersion ?? DATABASE_VERSION, {
				database,
				transaction
			});
		}
	});

	return {
		db,
		async cleanup() {
			db.close();
			await deleteTestDb(name);
		}
	};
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
