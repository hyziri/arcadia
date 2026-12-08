import { deleteDB, openDB, type IDBPDatabase } from 'idb';
import { afterEach, describe, expect, it } from 'vitest';

import { runMigrations } from '../../../src/lib/db/migrations';
import type { ArcadiaDbSchema } from '../../../src/lib/db/schema';

let dbName: string;
let db: IDBPDatabase<ArcadiaDbSchema> | undefined;

describe('migration 0001-add-git-tables', () => {
	afterEach(async () => {
		db?.close();
		db = undefined;
		await deleteDB(dbName);
	});

	it('creates git stores, key paths, and indexes at v1', async () => {
		dbName = `arcadia-migration-0001-${crypto.randomUUID()}`;
		db = await openDB<ArcadiaDbSchema>(dbName, 1, {
			upgrade(database, oldVersion, newVersion, transaction) {
				runMigrations(oldVersion, newVersion ?? 1, { database, transaction });
			}
		});

		expect(Array.from(db.objectStoreNames)).toEqual(
			expect.arrayContaining(['repos', 'refs', 'commits', 'objects', 'blobs'])
		);

		const tx = db.transaction(['repos', 'refs', 'commits', 'objects', 'blobs'], 'readonly');
		expect(tx.objectStore('repos').keyPath).toBe('id');
		expect(Array.from(tx.objectStore('repos').indexNames)).toEqual(['by-updated-at']);

		expect(tx.objectStore('refs').keyPath).toEqual(['repoId', 'name']);
		expect(Array.from(tx.objectStore('refs').indexNames)).toEqual(
			expect.arrayContaining(['by-repo', 'by-commit'])
		);

		expect(tx.objectStore('commits').keyPath).toBe('id');
		expect(Array.from(tx.objectStore('commits').indexNames)).toEqual(
			expect.arrayContaining(['by-parent', 'by-tree'])
		);

		expect(tx.objectStore('objects').keyPath).toBe('id');
		expect(Array.from(tx.objectStore('objects').indexNames)).toEqual([]);

		expect(tx.objectStore('blobs').keyPath).toBe('id');
		expect(Array.from(tx.objectStore('blobs').indexNames)).toEqual([]);
	});
});
