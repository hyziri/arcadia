/**
 * Provides access to Arcadia's shared SQLite database connection.
 *
 * Selects the platform SQLite adapter (currently `sqlite-wasm` over OPFS),
 * wraps it with slow-operation warning diagnostics, applies pending schema
 * migrations, and caches the initialized connection lazily.
 *
 * @example
 * ```ts
 * import { getDatabase, withTransaction } from '#lib/db-sqlite';
 *
 * const db = await getDatabase();
 * await withTransaction(db, 'readonly', undefined, (tx) =>
 * 	tx.executor.select('SELECT id FROM git_repo')
 * );
 * ```
 */

import { browser } from '$app/env';

import { DatabaseError } from '#lib/error';
import { getLogger } from '#lib/logger';

import { openWasmSqliteDriver } from './adapters/wasm';
import { SQLITE_SLOW_OP_WARN_MS, type SqliteDriver, type SqliteExecutor } from './driver';
import { runMigrations } from './migrations';

/** Filename of the SQLite database shared by the application. */
const DATABASE_NAME = 'arcadia.sqlite3';

/** Maximum SQL prefix length included in slow-operation warning logs. */
const MAX_LOGGED_SQL_LENGTH = 120;

/** Latest SQLite schema version; increment this when adding a migration. */
export const DATABASE_VERSION = 1;

const log = getLogger('db-sqlite/database');

/** Typed connection to the application's SQLite driver. */
export type Database = SqliteDriver;

/** Lazily initialized connection promise shared by all callers. */
let databasePromise: Promise<Database> | undefined;

/**
 * Opens or returns the shared application SQLite database connection.
 *
 * @returns The initialized {@link Database} driver.
 * @throws {DatabaseError} When called outside the browser or when opening/migrating fails.
 */
export async function getDatabase(): Promise<Database> {
	log.trace('getDatabase enter');

	if (!browser) {
		const error = new DatabaseError('SQLite is only available in the browser');
		log.error('database unavailable outside the browser', { err: error });
		throw error;
	}

	if (databasePromise === undefined) {
		databasePromise = openDatabase();
	}

	return databasePromise;
}

/** Opens the platform SQLite driver, applies pending migrations, and wraps failures in {@link DatabaseError}. */
async function openDatabase(): Promise<Database> {
	log.debug('opening sqlite database', {
		databaseName: DATABASE_NAME,
		databaseVersion: DATABASE_VERSION
	});

	let rawDriver: SqliteDriver | undefined;
	try {
		rawDriver = await openWasmSqliteDriver(DATABASE_NAME);
		const driver = wrapDriverWithSlowOpLogging(rawDriver);
		await runMigrations(driver, DATABASE_VERSION);

		log.info('sqlite database opened', { name: DATABASE_NAME, version: DATABASE_VERSION });
		return driver;
	} catch (error) {
		databasePromise = undefined;
		if (rawDriver !== undefined) {
			try {
				await rawDriver.close();
			} catch {
				// Best-effort cleanup; preserve the primary open/migration failure.
			}
		}

		const wrapped =
			error instanceof DatabaseError
				? error
				: new DatabaseError('Failed to open SQLite database', { cause: error });

		log.error('sqlite database opening failed', { err: wrapped });
		throw wrapped;
	}
}

/** Collapses whitespace, redacts SQL string literals, and truncates SQL for safe warning logs. */
function summarizeSql(sql: string): string {
	const sanitized = sql
		.replace(/'(?:''|[^'])*'/g, "'?'")
		.replace(/\s+/g, ' ')
		.trim();
	if (sanitized.length <= MAX_LOGGED_SQL_LENGTH) {
		return sanitized;
	}
	return `${sanitized.slice(0, MAX_LOGGED_SQL_LENGTH)}...`;
}

/** Races an async SQLite operation against {@link SQLITE_SLOW_OP_WARN_MS} and logs a warning if exceeded. */
async function traceSlowOp<T>(
	operation: 'execute' | 'executeMany' | 'select',
	sql: string,
	work: () => Promise<T>
): Promise<T> {
	const startedAt = performance.now();
	let warned = false;
	const timer = setTimeout(() => {
		warned = true;
		log.warn('slow sqlite operation', {
			operation,
			thresholdMs: SQLITE_SLOW_OP_WARN_MS,
			sql: summarizeSql(sql)
		});
	}, SQLITE_SLOW_OP_WARN_MS);

	try {
		return await work();
	} finally {
		clearTimeout(timer);
		if (warned) {
			log.warn('slow sqlite operation completed', {
				operation,
				durationMs: Math.round(performance.now() - startedAt),
				sql: summarizeSql(sql)
			});
		}
	}
}

/** Wraps a {@link SqliteExecutor} so every `execute`, `executeMany`, and `select` logs slow operations. */
function wrapExecutor(executor: SqliteExecutor): SqliteExecutor {
	return {
		execute(sql, params, signal) {
			return traceSlowOp('execute', sql, () => executor.execute(sql, params, signal));
		},
		executeMany(sql, paramSets, signal) {
			return traceSlowOp('executeMany', sql, () =>
				executor.executeMany(sql, paramSets, signal)
			);
		},
		select(sql, params, signal) {
			return traceSlowOp('select', sql, () => executor.select(sql, params, signal));
		}
	};
}

/**
 * Wraps a {@link SqliteDriver} with slow-operation warning logging for all queries and transactions.
 *
 * @param driver - Platform-specific SQLite driver instance.
 * @returns Wrapped {@link SqliteDriver} emitting warnings when operations exceed {@link SQLITE_SLOW_OP_WARN_MS}.
 */
export function wrapDriverWithSlowOpLogging(driver: SqliteDriver): SqliteDriver {
	return {
		...wrapExecutor(driver),
		transaction(work, signal) {
			return driver.transaction((tx) => work(wrapExecutor(tx)), signal);
		},
		close() {
			return driver.close();
		}
	};
}
