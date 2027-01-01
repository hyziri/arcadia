/**
 * Applies version-bounded migrations to an SQLite database.
 *
 * Reads `PRAGMA user_version` to determine the stored schema version and runs
 * each pending migration inside its own serialized transaction, updating
 * `PRAGMA user_version` atomically with the schema changes.
 *
 * @example
 * ```ts
 * await runMigrations(driver, DATABASE_VERSION);
 * ```
 */

import { DatabaseError } from '#lib/error';

import type { SqliteDriver, SqliteExecutor } from '../driver';

import { migrateToV1 } from './0001-add-git-tables';

/** A schema change associated with the database version it produces. */
interface Migration {
	/** Target SQLite `user_version` for this migration. */
	readonly version: number;

	/** Applies the schema change in the active migration transaction. */
	migrate: (db: SqliteExecutor) => Promise<void>;
}

/** Row returned by SQLite `PRAGMA user_version`. */
interface UserVersionRow {
	user_version: number;
}

/** Migrations ordered by ascending target version. */
const migrations: readonly Migration[] = [{ version: 1, migrate: migrateToV1 }];

/**
 * Applies migrations newer than the stored `PRAGMA user_version` up to `targetVersion`.
 *
 * @param driver - Open SQLite driver connection.
 * @param targetVersion - Target schema version to migrate up to.
 * @throws {DatabaseError} If reading `user_version` or applying a migration fails.
 */
export async function runMigrations(driver: SqliteDriver, targetVersion: number): Promise<void> {
	const rows = await driver.select<UserVersionRow>('PRAGMA user_version');
	const oldVersion = rows[0]?.user_version ?? 0;

	if (targetVersion <= oldVersion) {
		return;
	}

	for (const migration of migrations) {
		if (migration.version > oldVersion && migration.version <= targetVersion) {
			try {
				await driver.transaction(async (tx) => {
					const currentRows = await tx.select<UserVersionRow>('PRAGMA user_version');
					const currentVersion = currentRows[0]?.user_version ?? 0;
					if (currentVersion >= migration.version) {
						return;
					}

					await migration.migrate(tx);
					await tx.execute(`PRAGMA user_version = ${migration.version}`);
				});
			} catch (error) {
				throw new DatabaseError(`Migration to version ${migration.version} failed`, {
					cause: error
				});
			}
		}
	}
}
