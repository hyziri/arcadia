/**
 * Initial IndexedDB schema migration creating the git storage stores.
 *
 * Sets up repositories, per-repo branch refs, and global content-addressed
 * commits, objects, and blobs along with indexes for history and GC lookups.
 */

import { DbStore } from '../schema';
import type { MigrationContext } from './context';

/**
 * Creates the initial git storage object stores and indexes for database v1.
 *
 * @param context - Database and active version-change transaction.
 */
export function migrateToV1({ database }: MigrationContext): void {
	const repos = database.createObjectStore(DbStore.Repos, { keyPath: 'id' });
	repos.createIndex('by-updated-at', 'updatedAt');

	const refs = database.createObjectStore(DbStore.Refs, { keyPath: ['repoId', 'name'] });
	refs.createIndex('by-repo', 'repoId');
	// Note: IndexedDB automatically omits entries where `commitId` is `null`.
	refs.createIndex('by-commit', 'commitId');

	const commits = database.createObjectStore(DbStore.Commits, { keyPath: 'id' });
	commits.createIndex('by-parent', 'parentId');
	commits.createIndex('by-tree', 'treeId');

	database.createObjectStore(DbStore.Objects, { keyPath: 'id' });
	database.createObjectStore(DbStore.Blobs, { keyPath: 'id' });
}
