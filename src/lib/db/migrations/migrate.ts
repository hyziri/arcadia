/**
 * Applies version-bounded migrations during an IndexedDB schema upgrade.
 *
 * Each migration is tagged with the database version it produces. The runner
 * applies migrations newer than the stored version and no newer than the
 * requested version, in declaration order. IndexedDB commits these schema
 * changes with the version-change transaction or rolls them back on failure.
 *
 * @example
 * ```ts
 * runMigrations(oldVersion, targetVersion, { database, transaction });
 * ```
 */

import { DatabaseError } from '#lib/error';

import { migrateToV1 } from './0001-add-git-tables';
import type { MigrationContext } from './context';

/** A schema change associated with the database version it produces. */
interface Migration {
	/** Target IndexedDB version for this migration. */
	readonly version: number;

	/** Applies the schema change in the active version-change transaction. */
	migrate: (context: MigrationContext) => void;
}

/** Migrations ordered by ascending target version. */
const migrations: readonly Migration[] = [{ version: 1, migrate: migrateToV1 }];

/**
 * Applies migrations newer than `oldVersion` and up to `targetVersion`.
 *
 * @param oldVersion - The database version before this upgrade.
 * @param targetVersion - The database version being upgraded to.
 * @param context - The database and version-change transaction used by migrations.
 * @throws {DatabaseError} If a migration fails during the version-change transaction.
 */
export function runMigrations(
	oldVersion: number,
	targetVersion: number,
	context: MigrationContext
): void {
	if (targetVersion <= oldVersion) {
		return;
	}

	for (const migration of migrations) {
		if (migration.version > oldVersion && migration.version <= targetVersion) {
			try {
				migration.migrate(context);
			} catch (error) {
				throw new DatabaseError(`Migration to version ${migration.version} failed`, {
					cause: error
				});
			}
		}
	}
}
