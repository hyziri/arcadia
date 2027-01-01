import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { DbTable, TreeEntryKind, type Database } from '#lib/db-sqlite';
import { DatabaseError } from '#lib/error';

import {
	createTestSqliteDb,
	DEFAULT_BLOB_ID,
	DEFAULT_COMMIT_ID,
	DEFAULT_OBJECT_ID,
	DEFAULT_REF_NAME,
	DEFAULT_REPO_ID,
	DEFAULT_TIMESTAMP,
	makeCommitId,
	makeGitBlobRow,
	makeGitObjectRow,
	makeRefName,
	makeRefRow,
	makeRepoRow,
	makeTreeRow,
	seedSqliteRepoAndRef,
	type TestSqliteDb
} from '../../common';

let testDb: TestSqliteDb;
let db: Database;

describe('migrateToV1', () => {
	beforeAll(async () => {
		testDb = await createTestSqliteDb('migrate-v1');
		db = testDb.db;
	});

	afterEach(async () => {
		await testDb.reset();
	});

	afterAll(async () => {
		await testDb.cleanup();
	});

	it('creates all git_* tables and partial/composite indexes', async () => {
		const tables = await db.select<{ name: string }>(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'git_%' ORDER BY name"
		);
		const indexes = await db.select<{ name: string }>(
			"SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_git_%' ORDER BY name"
		);

		expect(tables.map((t) => t.name)).toEqual([
			DbTable.Blobs,
			DbTable.Commits,
			DbTable.Objects,
			DbTable.Refs,
			DbTable.Repos,
			DbTable.Trees,
			DbTable.TreeEntries
		]);
		expect(indexes.map((i) => i.name)).toEqual([
			`idx_${DbTable.Commits}_parent_id`,
			`idx_${DbTable.Commits}_tree_id`,
			`idx_${DbTable.Refs}_commit_id`,
			`idx_${DbTable.Repos}_updated_at`,
			`idx_${DbTable.TreeEntries}_child_blob_id`,
			`idx_${DbTable.TreeEntries}_child_object_id`,
			`idx_${DbTable.TreeEntries}_child_tree_id`
		]);
	});

	it('enforces PRAGMA foreign_keys = ON on the migrated connection', async () => {
		const rows = await db.select<{ foreign_keys: number }>('PRAGMA foreign_keys');
		expect(rows[0]?.foreign_keys).toBe(1);
	});

	it('allows inserting self-referential commit parent_id within a deferred transaction', async () => {
		const tree = makeTreeRow();
		const parentId = makeCommitId(1);
		const childId = makeCommitId(2);

		await db.execute(`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`, [tree.id]);
		await db.transaction(async (tx) => {
			await tx.execute(
				`INSERT INTO ${DbTable.Commits} (id, parent_id, tree_id, message, created_at) VALUES (?, ?, ?, ?, ?)`,
				[childId, parentId, tree.id, 'child', DEFAULT_TIMESTAMP]
			);
			await tx.execute(
				`INSERT INTO ${DbTable.Commits} (id, parent_id, tree_id, message, created_at) VALUES (?, NULL, ?, ?, ?)`,
				[parentId, tree.id, 'parent', DEFAULT_TIMESTAMP]
			);
		});

		const rows = await db.select<{ id: string }>(
			`SELECT id FROM ${DbTable.Commits} ORDER BY id`
		);
		expect(rows.map((r) => r.id)).toEqual([parentId, childId]);
	});

	it('allows inserting circular git_repo.head_ref and git_ref.repo_id within a deferred transaction', async () => {
		const { repo, ref } = await seedSqliteRepoAndRef(db);

		const repos = await db.select<{ id: string; head_ref: string }>(
			`SELECT id, head_ref FROM ${DbTable.Repos}`
		);
		const refs = await db.select<{ repo_id: string; name: string }>(
			`SELECT repo_id, name FROM ${DbTable.Refs}`
		);

		expect(repos).toEqual([{ id: repo.id, head_ref: repo.head_ref }]);
		expect(refs).toEqual([{ repo_id: ref.repo_id, name: ref.name }]);
	});

	it('cascades deletes from git_repo to git_ref and from git_tree to git_tree_entry', async () => {
		const { repo } = await seedSqliteRepoAndRef(db, { head_ref: null });
		const tree = makeTreeRow();
		const obj = makeGitObjectRow();

		await db.execute(`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`, [tree.id]);
		await db.execute(`INSERT INTO ${DbTable.Objects} (id, data) VALUES (?, ?)`, [
			obj.id,
			obj.data
		]);
		await db.execute(
			`INSERT INTO ${DbTable.TreeEntries} (tree_id, name, kind, child_tree_id, child_object_id, child_blob_id) VALUES (?, ?, ?, NULL, ?, NULL)`,
			[tree.id, 'card.json', TreeEntryKind.Object, obj.id]
		);

		await db.execute(`DELETE FROM ${DbTable.Repos} WHERE id = ?`, [repo.id]);
		await db.execute(`DELETE FROM ${DbTable.Trees} WHERE id = ?`, [tree.id]);

		await expect(db.select(`SELECT * FROM ${DbTable.Refs}`)).resolves.toEqual([]);
		await expect(db.select(`SELECT * FROM ${DbTable.TreeEntries}`)).resolves.toEqual([]);
	});

	// errors
	it('rejects wrong column types due to STRICT tables', async () => {
		const rejection = db.execute(
			`INSERT INTO ${DbTable.Repos} (id, head_ref, created_at, updated_at) VALUES (?, NULL, ?, ?)`,
			[DEFAULT_REPO_ID, 'not-an-integer', DEFAULT_TIMESTAMP]
		);

		await expect(rejection).rejects.toThrow(DatabaseError);
		await expect(rejection).rejects.toThrow(/cannot store TEXT value in INTEGER column/);
	});

	it('rejects self-parenting commits violating CHECK (parent_id IS NULL OR parent_id != id)', async () => {
		const tree = makeTreeRow();
		await db.execute(`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`, [tree.id]);

		const rejection = db.execute(
			`INSERT INTO ${DbTable.Commits} (id, parent_id, tree_id, message, created_at) VALUES (?, ?, ?, ?, ?)`,
			[DEFAULT_COMMIT_ID, DEFAULT_COMMIT_ID, tree.id, 'self-parent', DEFAULT_TIMESTAMP]
		);

		await expect(rejection).rejects.toThrow(DatabaseError);
		await expect(rejection).rejects.toThrow(/CHECK constraint failed/);
	});

	it.each([
		{
			label: 'tree kind with null child_tree_id',
			kind: TreeEntryKind.Tree,
			childTreeId: null,
			childObjectId: DEFAULT_OBJECT_ID,
			childBlobId: null
		},
		{
			label: 'object kind with child_tree_id also set',
			kind: TreeEntryKind.Object,
			childTreeId: DEFAULT_OBJECT_ID,
			childObjectId: DEFAULT_OBJECT_ID,
			childBlobId: null
		},
		{
			label: 'blob kind with null child_blob_id',
			kind: TreeEntryKind.Blob,
			childTreeId: null,
			childObjectId: null,
			childBlobId: null
		},
		{
			label: 'unknown kind value',
			kind: 'invalid',
			childTreeId: null,
			childObjectId: DEFAULT_OBJECT_ID,
			childBlobId: null
		}
	])(
		'rejects invalid git_tree_entry kind and child_* column combinations ($label)',
		async ({ kind, childTreeId, childObjectId, childBlobId }) => {
			const tree = makeTreeRow();
			const obj = makeGitObjectRow();
			const blob = makeGitBlobRow({ id: DEFAULT_BLOB_ID });

			await db.execute(`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`, [tree.id]);
			await db.execute(`INSERT INTO ${DbTable.Objects} (id, data) VALUES (?, ?)`, [
				obj.id,
				obj.data
			]);
			await db.execute(
				`INSERT INTO ${DbTable.Blobs} (id, mime_type, data) VALUES (?, ?, ?)`,
				[blob.id, blob.mime_type, blob.data]
			);

			const rejection = db.execute(
				`INSERT INTO ${DbTable.TreeEntries} (tree_id, name, kind, child_tree_id, child_object_id, child_blob_id) VALUES (?, ?, ?, ?, ?, ?)`,
				[tree.id, 'bad-entry', kind, childTreeId, childObjectId, childBlobId]
			);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/CHECK constraint failed/);
		}
	);

	it('rejects deleting referenced trees, objects, blobs, or commits due to ON DELETE RESTRICT', async () => {
		const tree = makeTreeRow();
		const obj = makeGitObjectRow();
		await db.execute(`INSERT INTO ${DbTable.Trees} (id) VALUES (?)`, [tree.id]);
		await db.execute(`INSERT INTO ${DbTable.Objects} (id, data) VALUES (?, ?)`, [
			obj.id,
			obj.data
		]);
		await db.execute(
			`INSERT INTO ${DbTable.Commits} (id, parent_id, tree_id, message, created_at) VALUES (?, NULL, ?, ?, ?)`,
			[DEFAULT_COMMIT_ID, tree.id, 'initial', DEFAULT_TIMESTAMP]
		);
		await db.execute(
			`INSERT INTO ${DbTable.TreeEntries} (tree_id, name, kind, child_tree_id, child_object_id, child_blob_id) VALUES (?, ?, ?, NULL, ?, NULL)`,
			[tree.id, 'card.json', TreeEntryKind.Object, obj.id]
		);

		const deleteTree = db.execute(`DELETE FROM ${DbTable.Trees} WHERE id = ?`, [tree.id]);
		await expect(deleteTree).rejects.toThrow(DatabaseError);
		await expect(deleteTree).rejects.toThrow(/FOREIGN KEY constraint failed/);

		const deleteObj = db.execute(`DELETE FROM ${DbTable.Objects} WHERE id = ?`, [obj.id]);
		await expect(deleteObj).rejects.toThrow(DatabaseError);
		await expect(deleteObj).rejects.toThrow(/FOREIGN KEY constraint failed/);
	});

	it('rejects dangling deferred foreign keys on COMMIT', async () => {
		const repo = makeRepoRow({ head_ref: DEFAULT_REF_NAME });
		const ref = makeRefRow({ name: makeRefName(1) });
		expect(ref.name).not.toBe(DEFAULT_REF_NAME);

		const rejection = db.transaction(async (tx) => {
			await tx.execute(
				`INSERT INTO ${DbTable.Repos} (id, head_ref, created_at, updated_at) VALUES (?, ?, ?, ?)`,
				[repo.id, repo.head_ref, repo.created_at, repo.updated_at]
			);
		});

		await expect(rejection).rejects.toThrow(DatabaseError);
		await expect(rejection).rejects.toThrow(/FOREIGN KEY constraint failed/);
		await expect(db.select(`SELECT * FROM ${DbTable.Repos}`)).resolves.toBeDefined();
	});
});
