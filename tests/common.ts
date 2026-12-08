/**
 * Shared IndexedDB and model fixture helpers for browser-based integration tests.
 *
 * Provides database teardown utilities and factory functions for constructing
 * valid `Repo` and `Ref` test fixtures.
 */

import * as v from 'valibot';

import { RepoIdSchema, type Ref, type Repo, type RepoId } from '#lib/model';

/** Default repository ID used across test fixtures. */
export const DEFAULT_REPO_ID = v.parse(RepoIdSchema, '01950000-0000-7000-8000-000000000001');

/**
 * Deletes a test IndexedDB database after its connections are closed.
 *
 * @param name - Database name to remove.
 */
export function deleteTestDb(name: string): Promise<void> {
	return new Promise((resolve, reject) => {
		const request = indexedDB.deleteDatabase(name);
		request.onsuccess = () => resolve();
		request.onerror = () => reject(request.error ?? new Error('Failed to delete db'));
	});
}

/**
 * Builds a deterministic `RepoId` from a numeric index.
 *
 * @param index - Non-negative integer encoded into the final UUID segment.
 */
export function makeRepoId(index: number): RepoId {
	return v.parse(RepoIdSchema, `01950000-0000-7000-8000-${String(index).padStart(12, '0')}`);
}

/**
 * Creates a `Repo` test fixture with sensible defaults.
 *
 * @param overrides - Partial repository fields to override the defaults.
 */
export function makeRepo(overrides: Partial<Repo> = {}): Repo {
	return {
		id: DEFAULT_REPO_ID,
		headRef: 'main',
		createdAt: 1000,
		updatedAt: 1000,
		...overrides
	};
}

/**
 * Creates a `Ref` test fixture with sensible defaults.
 *
 * @param overrides - Partial ref fields to override the defaults.
 */
export function makeRef(overrides: Partial<Ref> = {}): Ref {
	return {
		repoId: DEFAULT_REPO_ID,
		name: 'main',
		commitId: null,
		...overrides
	};
}
