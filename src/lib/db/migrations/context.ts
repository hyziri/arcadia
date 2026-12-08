/** Provides the database handles required by an IndexedDB schema migration. */

import type { IDBPDatabase, IDBPTransaction, StoreNames } from 'idb';

import type { ArcadiaDbSchema } from '../schema';

/** Database and active transaction passed to each schema migration. */
export interface MigrationContext {
	/** Database whose schema is being upgraded. */
	database: IDBPDatabase<ArcadiaDbSchema>;
	/** Transaction in which schema changes must be made. */
	transaction: IDBPTransaction<ArcadiaDbSchema, StoreNames<ArcadiaDbSchema>[], 'versionchange'>;
}
