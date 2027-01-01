/**
 * Core synchronous SQLite execution engine running inside a Web Worker.
 *
 * Manages the `@sqlite.org/sqlite-wasm` module, `opfs-sahpool` VFS initialization,
 * connection pragmas (`foreign_keys = ON`, `busy_timeout`), and prepared statement
 * execution for `execute`, `executeMany`, and `select`.
 */

import sqlite3InitModule, {
	type Database,
	type SAHPoolUtil,
	type Sqlite3Static
} from '@sqlite.org/sqlite-wasm';

import { SQLITE_OP_TIMEOUT_MS, type ExecuteResult, type SqlValue } from '../driver';

/** Options accepted by `installOpfsSAHPoolVfs`, including `forceReinitIfPreviouslyFailed`. */
type OpfsSAHPoolInstallOptions = Parameters<Sqlite3Static['installOpfsSAHPoolVfs']>[0] & {
	forceReinitIfPreviouslyFailed?: boolean;
};

/** OPFS directory name registered for the SQLite SAHPool VFS. */
const OPFS_VFS_NAME = 'arcadia-opfs';

/** Maximum number of attempts to install the OPFS SAHPool VFS on startup. */
const OPFS_OPEN_MAX_ATTEMPTS = 3;

/** Base backoff delay (ms) between OPFS SAHPool VFS initialization retries. */
const OPFS_OPEN_RETRY_DELAY_MS = 100;

/** Core SQLite engine instance backed by `opfs-sahpool`. */
export class SqliteWorkerEngine {
	private sqlite3: Sqlite3Static | undefined;
	private poolUtil: SAHPoolUtil | undefined;
	private db: Database | undefined;

	/**
	 * Initializes `sqlite-wasm`, installs the `opfs-sahpool` VFS, and opens `dbName`.
	 *
	 * @param dbName - Database filename inside the SAHPool VFS.
	 */
	async open(dbName: string): Promise<void> {
		if (this.db !== undefined) {
			return;
		}

		const sqlite3 = await sqlite3InitModule();
		const poolUtil = await installPoolWithRetry(sqlite3);
		const db = new poolUtil.OpfsSAHPoolDb(`/${dbName}`);

		try {
			db.exec('PRAGMA foreign_keys = ON;');
			db.exec(`PRAGMA busy_timeout = ${SQLITE_OP_TIMEOUT_MS};`);
		} catch (error) {
			db.close();
			throw error;
		}

		this.sqlite3 = sqlite3;
		this.poolUtil = poolUtil;
		this.db = db;
	}

	/**
	 * Executes a parameterized non-query SQL statement.
	 *
	 * @param sql - Parameterized SQL statement.
	 * @param params - Positional parameter bindings.
	 * @returns Mutation metadata (`changes` and `lastInsertRowid`).
	 */
	execute(sql: string, params?: readonly SqlValue[]): ExecuteResult {
		const { db, sqlite3 } = this.requireOpen();
		const stmt = db.prepare(sql);
		try {
			if (params !== undefined && params.length > 0) {
				stmt.bind(params);
			}
			stmt.step();
			return {
				changes: db.changes(false, false),
				lastInsertRowid: sqlite3.capi.sqlite3_last_insert_rowid(db)
			};
		} finally {
			stmt.finalize();
		}
	}

	/**
	 * Executes a parameterized non-query SQL statement once per parameter set.
	 *
	 * @param sql - Parameterized SQL statement.
	 * @param paramSets - Array of positional parameter bindings.
	 * @returns Aggregated mutation metadata (`changes` summed across all parameter sets).
	 */
	executeMany(sql: string, paramSets: readonly (readonly SqlValue[])[]): ExecuteResult {
		const { db, sqlite3 } = this.requireOpen();
		if (paramSets.length === 0) {
			return { changes: 0, lastInsertRowid: 0 };
		}

		const stmt = db.prepare(sql);
		let totalChanges = 0;
		try {
			for (const params of paramSets) {
				stmt.clearBindings();
				if (params.length > 0) {
					stmt.bind(params);
				}
				stmt.step();
				stmt.reset();
				totalChanges += db.changes(false, false);
			}

			return {
				changes: totalChanges,
				lastInsertRowid: sqlite3.capi.sqlite3_last_insert_rowid(db)
			};
		} finally {
			stmt.finalize();
		}
	}

	/**
	 * Executes a parameterized `SELECT` query and returns all matching rows.
	 *
	 * @param sql - Parameterized `SELECT` statement.
	 * @param params - Positional parameter bindings.
	 * @returns Array of row objects keyed by column name.
	 */
	select<Row extends object>(sql: string, params?: readonly SqlValue[]): Row[] {
		const { db } = this.requireOpen();
		const stmt = db.prepare(sql);
		try {
			if (params !== undefined && params.length > 0) {
				stmt.bind(params);
			}
			const rows: Row[] = [];
			while (stmt.step()) {
				rows.push(stmt.get({}) as Row);
			}
			return rows;
		} finally {
			stmt.finalize();
		}
	}

	/** Closes the open SQLite database connection if present. */
	close(): void {
		if (this.db !== undefined) {
			this.db.close();
			this.db = undefined;
		}
		this.poolUtil = undefined;
		this.sqlite3 = undefined;
	}

	/** Ensures the database connection has been opened before executing queries. */
	private requireOpen(): { db: Database; sqlite3: Sqlite3Static } {
		if (this.db === undefined || this.sqlite3 === undefined) {
			throw new Error('SQLite database is not open');
		}
		return { db: this.db, sqlite3: this.sqlite3 };
	}
}

/** Installs the OPFS SAHPool VFS, retrying briefly if previous handles are still releasing. */
async function installPoolWithRetry(sqlite3: Sqlite3Static): Promise<SAHPoolUtil> {
	let lastError: unknown;
	for (let attempt = 1; attempt <= OPFS_OPEN_MAX_ATTEMPTS; attempt++) {
		try {
			const options: OpfsSAHPoolInstallOptions = {
				name: OPFS_VFS_NAME,
				preserveOnInitFailure: true,
				forceReinitIfPreviouslyFailed: attempt > 1
			};
			return await sqlite3.installOpfsSAHPoolVfs(options);
		} catch (error) {
			lastError = error;
			if (attempt < OPFS_OPEN_MAX_ATTEMPTS) {
				await new Promise((resolve) =>
					setTimeout(resolve, OPFS_OPEN_RETRY_DELAY_MS * attempt)
				);
			}
		}
	}
	throw lastError;
}
