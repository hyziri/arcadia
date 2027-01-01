import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const mockEnv = vi.hoisted(() => ({ browser: true, dev: false }));

vi.mock('$app/env', () => mockEnv);

import { DbTable, getDatabase, type Database } from '#lib/db-sqlite';

let openedDb: Database | undefined;

describe('getDatabase', () => {
	beforeAll(() => {
		vi.spyOn(console, 'info').mockImplementation(() => {});
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.spyOn(console, 'error').mockImplementation(() => {});
	});

	afterAll(async () => {
		vi.restoreAllMocks();
		if (openedDb !== undefined) {
			await openedDb.close();
		}
	});

	it('opens the OPFS-backed SQLite database and applies v1 schema migrations', async () => {
		openedDb = await getDatabase();

		const tables = await openedDb.select<{ name: string }>(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'git_%' ORDER BY name"
		);
		const versionRows = await openedDb.select<{ user_version: number }>('PRAGMA user_version');

		expect(tables.map((row) => row.name)).toEqual([
			DbTable.Blobs,
			DbTable.Commits,
			DbTable.Objects,
			DbTable.Refs,
			DbTable.Repos,
			DbTable.Trees,
			DbTable.TreeEntries
		]);
		expect(versionRows[0]?.user_version).toBe(1);
	});

	it('returns the same shared connection instance across concurrent calls', async () => {
		const [first, second] = await Promise.all([getDatabase(), getDatabase()]);
		openedDb = first;

		expect(first).toBe(second);
	});
});
