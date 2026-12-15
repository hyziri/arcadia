/**
 * Provides access to Arcadia's shared IndexedDB connection.
 *
 * Opens the database lazily in browser environments, applies pending schema
 * migrations during upgrades, and wraps storage failures in {@link DatabaseError}.
 *
 * @example
 * ```ts
 * import { getDatabase } from '#lib/db';
 *
 * const database = await getDatabase();
 * const repos = await database.getAll('repos');
 * ```
 */

import { browser } from '$app/env';

import { openDB, type IDBPDatabase } from 'idb';

import { DatabaseError } from '#lib/error';
import { getLogger } from '#lib/logger';

import { runMigrations } from './migrations';
import type { ArcadiaDbSchema } from './schema';

/** Name of the IndexedDB database shared by the application. */
const DATABASE_NAME = 'arcadia';

/** Latest schema version; increment this when adding a migration. */
export const DATABASE_VERSION = 1;

const log = getLogger('db/database');

/** Typed connection to the application's IndexedDB schema. */
export type Database = IDBPDatabase<ArcadiaDbSchema>;

/** Lazily initialized connection promise shared by all callers. */
let databasePromise: Promise<Database> | undefined;

/**
 * Opens or returns the shared application database connection.
 *
 * @returns The application's IndexedDB connection.
 * @throws {DatabaseError} When called outside the browser or when opening/upgrading fails.
 */
export async function getDatabase(): Promise<Database> {
	log.trace('getDatabase enter');

	if (!browser) {
		const error = new DatabaseError('IndexedDB is only available in the browser');
		log.error('database unavailable outside the browser', { err: error });
		throw error;
	}

	if (!databasePromise) {
		databasePromise = openDatabase();
	}

	return databasePromise;
}

/** Opens IndexedDB, runs pending migrations, and wraps failures in {@link DatabaseError}. */
async function openDatabase(): Promise<Database> {
	log.debug('opening database', {
		databaseName: DATABASE_NAME,
		databaseVersion: DATABASE_VERSION
	});

	try {
		const database = await openDB<ArcadiaDbSchema>(DATABASE_NAME, DATABASE_VERSION, {
			upgrade(db, oldVersion, newVersion, transaction) {
				runMigrations(oldVersion, newVersion ?? DATABASE_VERSION, {
					database: db,
					transaction
				});

				log.info('database upgraded', { oldVersion, newVersion });
			},
			blocking() {
				log.warn('database connection blocking upgrade in another tab; closing');
				databasePromise = undefined;
				database.close();
			},
			terminated() {
				log.warn('database connection terminated unexpectedly');
				databasePromise = undefined;
			}
		});

		log.info('database opened', { name: DATABASE_NAME, version: DATABASE_VERSION });
		return database;
	} catch (error) {
		databasePromise = undefined;
		const wrapped =
			error instanceof DatabaseError
				? error
				: new DatabaseError('Failed to open IndexedDB database', { cause: error });

		log.error('database opening failed', { err: wrapped });
		throw wrapped;
	}
}
