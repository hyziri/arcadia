/**
 * IndexedDB connection, schema, and transaction primitives.
 *
 * Re-exports the shared {@link getDatabase} connection, {@link DbStore} and
 * {@link ArcadiaDbSchema} definitions, and {@link withTransaction} /
 * {@link wrapDatabaseError} helpers for repositories and services.
 */

export { getDatabase } from './database';
export type { Database } from './database';

export { withTransaction, wrapDatabaseError } from './transaction';
export type { Transaction, TransactionMode } from './transaction';

export { DbStore } from './schema';
export type { ArcadiaDbSchema } from './schema';
