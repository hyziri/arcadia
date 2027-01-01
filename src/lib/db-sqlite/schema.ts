/**
 * SQLite schema definitions for Arcadia's local-first storage.
 *
 * Defines table name constants and persisted SQLite row shapes used by
 * migrations, database queries, and repositories for compile-time typing.
 */

import type { BlobId, CommitId, ObjectId, RefName, RepoId, Timestamp } from '#lib/model';

/** SQLite table names for Arcadia's local storage. */
export const DbTable = {
	Repos: 'git_repo',
	Refs: 'git_ref',
	Commits: 'git_commit',
	Trees: 'git_tree',
	TreeEntries: 'git_tree_entry',
	Objects: 'git_object',
	Blobs: 'git_blob'
} as const;

/** Union of valid SQLite table names. */
export type DbTable = (typeof DbTable)[keyof typeof DbTable];

/** Target kinds referenced by a row in `git_tree_entry`. */
export const TreeEntryKind = {
	Tree: 'tree',
	Object: 'object',
	Blob: 'blob'
} as const;

/** Union of valid `git_tree_entry` target kinds. */
export type TreeEntryKind = (typeof TreeEntryKind)[keyof typeof TreeEntryKind];

/** Persisted row shape for the `git_repo` table. */
export interface RepoRow {
	id: RepoId;
	head_ref: RefName | null;
	created_at: Timestamp;
	updated_at: Timestamp;
}

/** Persisted row shape for the `git_ref` table. */
export interface RefRow {
	repo_id: RepoId;
	name: RefName;
	commit_id: CommitId | null;
}

/** Persisted row shape for the `git_commit` table. */
export interface CommitRow {
	id: CommitId;
	parent_id: CommitId | null;
	tree_id: ObjectId;
	message: string;
	created_at: Timestamp;
}

/** Persisted row shape for the `git_tree` table. */
export interface TreeRow {
	id: ObjectId;
}

/** Persisted row shape for the `git_tree_entry` table. */
export interface TreeEntryRow {
	tree_id: ObjectId;
	name: string;
	kind: TreeEntryKind;
	child_tree_id: ObjectId | null;
	child_object_id: ObjectId | null;
	child_blob_id: BlobId | null;
}

/** Persisted row shape for the `git_object` table (JSON payloads). */
export interface GitObjectRow {
	id: ObjectId;
	data: string;
}

/** Persisted row shape for the `git_blob` table. */
export interface GitBlobRow {
	id: BlobId;
	mime_type: string;
	data: Uint8Array;
}

/** Typed mapping of SQLite table names to their persisted row shapes. */
export interface ArcadiaSqliteSchema {
	[DbTable.Repos]: RepoRow;
	[DbTable.Refs]: RefRow;
	[DbTable.Commits]: CommitRow;
	[DbTable.Trees]: TreeRow;
	[DbTable.TreeEntries]: TreeEntryRow;
	[DbTable.Objects]: GitObjectRow;
	[DbTable.Blobs]: GitBlobRow;
}
