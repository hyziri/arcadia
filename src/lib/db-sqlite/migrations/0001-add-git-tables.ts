/**
 * Initial SQLite schema migration creating the git storage tables and indexes.
 *
 * Sets up repositories, per-repo branch refs, and global content-addressed
 * commits, trees, tree entries, JSON objects, and blobs with foreign keys,
 * check constraints, and partial indexes for BFS traversal and GC lookups.
 */

import type { SqliteExecutor } from '../driver';
import { DbTable, TreeEntryKind } from '../schema';

/**
 * Creates the initial git storage tables and indexes for database v1.
 *
 * @param db - Active SQLite executor inside the migration transaction.
 * @throws {DatabaseError} If any DDL statement fails.
 */
export async function migrateToV1(db: SqliteExecutor): Promise<void> {
	await db.execute(`
		CREATE TABLE ${DbTable.Trees} (
			id TEXT PRIMARY KEY
		) STRICT;
	`);

	await db.execute(`
		CREATE TABLE ${DbTable.Objects} (
			id TEXT PRIMARY KEY,
			data TEXT NOT NULL
		) STRICT;
	`);

	await db.execute(`
		CREATE TABLE ${DbTable.Blobs} (
			id TEXT PRIMARY KEY,
			mime_type TEXT NOT NULL,
			data BLOB NOT NULL
		) STRICT;
	`);

	await db.execute(`
		CREATE TABLE ${DbTable.Commits} (
			id TEXT PRIMARY KEY,
			parent_id TEXT REFERENCES ${DbTable.Commits}(id) ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED,
			tree_id TEXT NOT NULL REFERENCES ${DbTable.Trees}(id) ON DELETE RESTRICT,
			message TEXT NOT NULL,
			created_at INTEGER NOT NULL,
			CHECK (parent_id IS NULL OR parent_id != id)
		) STRICT;
	`);

	await db.execute(`
		CREATE INDEX idx_${DbTable.Commits}_parent_id
		ON ${DbTable.Commits}(parent_id)
		WHERE parent_id IS NOT NULL;
	`);

	await db.execute(`
		CREATE INDEX idx_${DbTable.Commits}_tree_id
		ON ${DbTable.Commits}(tree_id);
	`);

	await db.execute(`
		CREATE TABLE ${DbTable.Repos} (
			id TEXT PRIMARY KEY,
			head_ref TEXT,
			created_at INTEGER NOT NULL,
			updated_at INTEGER NOT NULL,
			FOREIGN KEY (id, head_ref) REFERENCES ${DbTable.Refs}(repo_id, name) ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED
		) STRICT;
	`);

	await db.execute(`
		CREATE INDEX idx_${DbTable.Repos}_updated_at
		ON ${DbTable.Repos}(updated_at DESC, id);
	`);

	await db.execute(`
		CREATE TABLE ${DbTable.Refs} (
			repo_id TEXT NOT NULL REFERENCES ${DbTable.Repos}(id) ON DELETE CASCADE,
			name TEXT NOT NULL,
			commit_id TEXT REFERENCES ${DbTable.Commits}(id) ON DELETE RESTRICT,
			PRIMARY KEY (repo_id, name)
		) STRICT;
	`);

	await db.execute(`
		CREATE INDEX idx_${DbTable.Refs}_commit_id
		ON ${DbTable.Refs}(commit_id)
		WHERE commit_id IS NOT NULL;
	`);

	await db.execute(`
		CREATE TABLE ${DbTable.TreeEntries} (
			tree_id TEXT NOT NULL REFERENCES ${DbTable.Trees}(id) ON DELETE CASCADE,
			name TEXT NOT NULL,
			kind TEXT NOT NULL CHECK (kind IN ('${TreeEntryKind.Tree}', '${TreeEntryKind.Object}', '${TreeEntryKind.Blob}')),
			child_tree_id TEXT REFERENCES ${DbTable.Trees}(id) ON DELETE RESTRICT,
			child_object_id TEXT REFERENCES ${DbTable.Objects}(id) ON DELETE RESTRICT,
			child_blob_id TEXT REFERENCES ${DbTable.Blobs}(id) ON DELETE RESTRICT,
			PRIMARY KEY (tree_id, name),
			CHECK (
				(kind = '${TreeEntryKind.Tree}' AND child_tree_id IS NOT NULL AND child_object_id IS NULL AND child_blob_id IS NULL) OR
				(kind = '${TreeEntryKind.Object}' AND child_tree_id IS NULL AND child_object_id IS NOT NULL AND child_blob_id IS NULL) OR
				(kind = '${TreeEntryKind.Blob}' AND child_tree_id IS NULL AND child_object_id IS NULL AND child_blob_id IS NOT NULL)
			)
		) STRICT;
	`);

	await db.execute(`
		CREATE INDEX idx_${DbTable.TreeEntries}_child_tree_id
		ON ${DbTable.TreeEntries}(child_tree_id)
		WHERE child_tree_id IS NOT NULL;
	`);

	await db.execute(`
		CREATE INDEX idx_${DbTable.TreeEntries}_child_object_id
		ON ${DbTable.TreeEntries}(child_object_id)
		WHERE child_object_id IS NOT NULL;
	`);

	await db.execute(`
		CREATE INDEX idx_${DbTable.TreeEntries}_child_blob_id
		ON ${DbTable.TreeEntries}(child_blob_id)
		WHERE child_blob_id IS NOT NULL;
	`);
}
