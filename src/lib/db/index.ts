/**
 * IndexedDB connection and transaction lifecycle helpers.
 *
 * Exposes the shared database connection and atomic transaction wrapper.
 */

export { getDatabase } from './database';
export type { Database } from './database';

export { withTransaction } from './transaction';
