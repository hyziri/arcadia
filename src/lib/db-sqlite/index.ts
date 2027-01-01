/**
 * SQLite connection, schema, driver, and transaction primitives.
 */

export { DATABASE_VERSION, getDatabase, type Database } from './database';
export { SQLITE_OP_TIMEOUT_MS, SQLITE_SLOW_OP_WARN_MS } from './driver';
export type { ExecuteResult, SqlValue, SqliteDriver, SqliteExecutor } from './driver';
export { DbTable, TreeEntryKind } from './schema';
export type {
	ArcadiaSqliteSchema,
	CommitRow,
	GitBlobRow,
	GitObjectRow,
	RefRow,
	RepoRow,
	TreeEntryRow,
	TreeRow
} from './schema';
export { withTransaction, type Transaction, type TransactionMode } from './transaction';
