/**
 * Isolated SQLite setup, teardown, mock, and row fixture helpers for tests.
 *
 * Provides unit-test mock drivers (`makeMockSqliteDriver`), isolated OPFS-backed
 * test databases (`createTestSqliteDb`), and row/seed helpers for `db-sqlite` tests.
 *
 * @example
 * ```ts
 * import { afterAll, afterEach, beforeAll } from 'vitest';
 *
 * import { createTestSqliteDb, type TestSqliteDb } from '../common';
 *
 * let testDb: TestSqliteDb;
 *
 * beforeAll(async () => {
 *     testDb = await createTestSqliteDb('wasm');
 * });
 *
 * afterEach(async () => {
 *     await testDb.reset();
 * });
 *
 * afterAll(async () => {
 *     await testDb.cleanup();
 * });
 * ```
 */

import { vi, type MockedObject } from 'vitest';

import {
	DATABASE_VERSION,
	DbTable,
	TreeEntryKind,
	type CommitRow,
	type Database,
	type GitBlobRow,
	type GitObjectRow,
	type RefRow,
	type RepoRow,
	type SqliteDriver,
	type SqliteExecutor,
	type TreeEntryRow,
	type TreeRow
} from '#lib/db-sqlite';

import { openWasmSqliteDriver } from '../../src/lib/db-sqlite/adapters/wasm';
import { runMigrations } from '../../src/lib/db-sqlite/migrations';

import {
	DEFAULT_COMMIT_ID,
	DEFAULT_OBJECT_ID,
	DEFAULT_REF_NAME,
	DEFAULT_REPO_ID,
	DEFAULT_TIMESTAMP
} from './git';

/** OPFS directory name used by {@link SqliteWorkerEngine}. */
const OPFS_VFS_DIR = 'arcadia-opfs';

/** Handle to an isolated test SQLite database and its lifecycle helpers. */
export interface TestSqliteDb {
	/** Open SQLite driver instance for the test. */
	db: Database;
	/** Unique database filename inside the OPFS SAHPool VFS. */
	name: string;
	/** Resets all tables and reapplies migrations (when enabled) between tests. */
	reset: () => Promise<void>;
	/** Resets tables and closes the underlying SQLite driver connection. */
	cleanup: () => Promise<void>;
}

/** Options controlling isolated test SQLite database creation. */
export interface CreateTestSqliteDbOptions {
	/** Whether to run pending migrations after opening (default `true`). */
	migrate?: boolean;
}

/** Vitest mock wrapper around {@link SqliteExecutor}. */
export type MockSqliteExecutor = MockedObject<SqliteExecutor>;

/** Vitest mock wrapper around {@link SqliteDriver}. */
export interface MockSqliteDriver extends MockedObject<SqliteDriver> {
	/** Mock executor passed into `transaction(work)` callbacks by default. */
	txExecutor: MockSqliteExecutor;
}

/**
 * Creates a mock {@link SqliteExecutor} with `vi.fn()` spies for unit tests.
 *
 * @returns A {@link MockSqliteExecutor} returning empty results by default.
 */
export function makeMockSqliteExecutor(): MockSqliteExecutor {
	return {
		execute: vi.fn<SqliteExecutor['execute']>(() =>
			Promise.resolve({ changes: 0, lastInsertRowid: 0 })
		),
		executeMany: vi.fn<SqliteExecutor['executeMany']>(() =>
			Promise.resolve({ changes: 0, lastInsertRowid: 0 })
		),
		select: vi.fn<SqliteExecutor['select']>(() => Promise.resolve([]))
	} as unknown as MockSqliteExecutor;
}

/**
 * Creates a mock {@link SqliteDriver} with `vi.fn()` spies for unit tests.
 *
 * @param overrides - Optional method overrides applied on top of default spies.
 * @returns A {@link MockSqliteDriver} whose `transaction()` invokes `work(txExecutor)` by default.
 */
export function makeMockSqliteDriver(overrides: Partial<SqliteDriver> = {}): MockSqliteDriver {
	const base = makeMockSqliteExecutor();
	const txExecutor = makeMockSqliteExecutor();

	const driver = {
		...base,
		txExecutor,
		transaction: vi.fn<SqliteDriver['transaction']>((work) => work(txExecutor)),
		close: vi.fn<SqliteDriver['close']>(() => Promise.resolve(undefined))
	} as unknown as MockSqliteDriver;

	return Object.assign(driver, overrides);
}

/**
 * Opens an isolated test SQLite database backed by `sqlite-wasm` and OPFS.
 *
 * @param suite - Name identifying the test suite for which the database is created.
 * @param options - Optional creation settings (e.g., skipping migrations).
 * @returns A {@link TestSqliteDb} handle with the opened driver and cleanup helper.
 * @throws {DatabaseError} If opening the worker database or running migrations fails.
 */
export async function createTestSqliteDb(
	suite: string,
	options: CreateTestSqliteDbOptions = {}
): Promise<TestSqliteDb> {
	const name = `arcadia-test-${suite}.sqlite3`;
	const db = await openWasmSqliteDriver(name);

	const shouldMigrate = options.migrate ?? true;

	try {
		await resetSqliteDatabase(db);
		if (shouldMigrate) {
			await runMigrations(db, DATABASE_VERSION);
		}
	} catch (error) {
		await db.close();
		throw error;
	}

	const reset = async (): Promise<void> => {
		const tables = await db.select<{ name: string }>(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
		);
		await db.transaction(async (tx) => {
			await tx.execute('PRAGMA defer_foreign_keys = ON');
			for (const { name: tableName } of tables) {
				await tx.execute(`DELETE FROM "${tableName}"`);
			}
		});
	};

	return {
		db,
		name,
		reset,
		async cleanup() {
			try {
				await resetSqliteDatabase(db);
			} finally {
				await db.close();
			}
		}
	};
}

/** Drops all user tables and resets `PRAGMA user_version = 0` on an open test database. */
async function resetSqliteDatabase(db: Database): Promise<void> {
	const tables = await db.select<{ name: string }>(
		"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
	);
	await db.execute('PRAGMA foreign_keys = OFF');
	try {
		for (const { name } of tables) {
			await db.execute(`DROP TABLE IF EXISTS "${name}"`);
		}
		await db.execute('PRAGMA user_version = 0');
	} finally {
		await db.execute('PRAGMA foreign_keys = ON');
	}
}

/**
 * Removes the OPFS SAHPool directory so subsequent tests do not exhaust pool capacity.
 */
export async function deleteOpfsSqliteStorage(): Promise<void> {
	if (typeof navigator === 'undefined' || navigator.storage === undefined) {
		return;
	}

	const root = await navigator.storage.getDirectory();
	try {
		await root.removeEntry(OPFS_VFS_DIR, { recursive: true });
	} catch (error) {
		if (error instanceof DOMException && error.name === 'NotFoundError') {
			return;
		}
		throw error;
	}
}

/** Builds a persisted {@link RepoRow} fixture with optional overrides. */
export function makeRepoRow(overrides: Partial<RepoRow> = {}): RepoRow {
	return {
		id: DEFAULT_REPO_ID,
		head_ref: DEFAULT_REF_NAME,
		created_at: DEFAULT_TIMESTAMP,
		updated_at: DEFAULT_TIMESTAMP,
		...overrides
	};
}

/** Builds a persisted {@link RefRow} fixture with optional overrides. */
export function makeRefRow(overrides: Partial<RefRow> = {}): RefRow {
	return {
		repo_id: DEFAULT_REPO_ID,
		name: DEFAULT_REF_NAME,
		commit_id: null,
		...overrides
	};
}

/** Builds a persisted {@link CommitRow} fixture with optional overrides. */
export function makeCommitRow(overrides: Partial<CommitRow> = {}): CommitRow {
	return {
		id: DEFAULT_COMMIT_ID,
		parent_id: null,
		tree_id: DEFAULT_OBJECT_ID,
		message: 'Initial commit',
		created_at: DEFAULT_TIMESTAMP,
		...overrides
	};
}

/** Builds a persisted {@link TreeRow} fixture with optional overrides. */
export function makeTreeRow(overrides: Partial<TreeRow> = {}): TreeRow {
	return {
		id: DEFAULT_OBJECT_ID,
		...overrides
	};
}

/** Builds a persisted {@link TreeEntryRow} fixture with optional overrides. */
export function makeTreeEntryRow(overrides: Partial<TreeEntryRow> = {}): TreeEntryRow {
	return {
		tree_id: DEFAULT_OBJECT_ID,
		name: 'entry.json',
		kind: TreeEntryKind.Object,
		child_tree_id: null,
		child_object_id: DEFAULT_OBJECT_ID,
		child_blob_id: null,
		...overrides
	};
}

/** Builds a persisted {@link GitObjectRow} fixture with optional overrides. */
export function makeGitObjectRow(overrides: Partial<GitObjectRow> = {}): GitObjectRow {
	return {
		id: DEFAULT_OBJECT_ID,
		data: JSON.stringify({ name: 'Test' }),
		...overrides
	};
}

/** Builds a persisted {@link GitBlobRow} fixture with optional overrides. */
export function makeGitBlobRow(overrides: Partial<GitBlobRow> = {}): GitBlobRow {
	return {
		id: DEFAULT_OBJECT_ID as unknown as GitBlobRow['id'],
		mime_type: 'application/octet-stream',
		data: new Uint8Array([1, 2, 3, 4]),
		...overrides
	};
}

/**
 * Seeds a `git_repo` row and its matching `git_ref` row inside a transaction.
 *
 * @param db - Open SQLite driver to seed.
 * @param repoOverrides - Optional overrides for the seeded {@link RepoRow}.
 * @param refOverrides - Optional overrides for the seeded {@link RefRow}.
 * @returns The seeded `{ repo, ref }` rows.
 */
export async function seedSqliteRepoAndRef(
	db: SqliteDriver,
	repoOverrides: Partial<RepoRow> = {},
	refOverrides: Partial<RefRow> = {}
): Promise<{ repo: RepoRow; ref: RefRow }> {
	const repo = makeRepoRow(repoOverrides);
	const ref = makeRefRow({
		repo_id: repo.id,
		...(repo.head_ref !== null ? { name: repo.head_ref } : {}),
		...refOverrides
	});

	await db.transaction(async (tx) => {
		await tx.execute(
			`INSERT INTO ${DbTable.Repos} (id, head_ref, created_at, updated_at) VALUES (?, ?, ?, ?)`,
			[repo.id, repo.head_ref, repo.created_at, repo.updated_at]
		);
		await tx.execute(
			`INSERT INTO ${DbTable.Refs} (repo_id, name, commit_id) VALUES (?, ?, ?)`,
			[ref.repo_id, ref.name, ref.commit_id]
		);
	});

	return { repo, ref };
}
