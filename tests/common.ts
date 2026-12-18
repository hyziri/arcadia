/**
 * Shared IndexedDB and model fixture helpers for browser-based integration tests.
 *
 * Provides database teardown utilities and factory functions for constructing
 * valid `Repo` and `Ref` test fixtures.
 */

import * as v from 'valibot';
import { openDB } from 'idb';

import {
	BlobIdSchema,
	CommitIdSchema,
	ObjectIdSchema,
	RepoIdSchema,
	type BlobId,
	type Commit,
	type CommitId,
	type GitBlob,
	type GitObject,
	type ObjectId,
	type Ref,
	type Repo,
	type RepoId
} from '#lib/model';
import { type ArcadiaDbSchema, type Database } from '#lib/db';

import { DATABASE_VERSION } from '../src/lib/db/database';
import { runMigrations } from '../src/lib/db/migrations';
import type { Toast } from '#lib/state';

/** Handle to an isolated test IndexedDB database and its teardown helper. */
export interface TestDb {
	/** Open IndexedDB database instance for the test. */
	db: Database;
	/** Closes the database connection and deletes the underlying test database. */
	cleanup: () => Promise<void>;
}

type TreeObject = Extract<GitObject, { type: 'tree' }>;
type JsonObject = Extract<GitObject, { type: 'json' }>;

/** Default repository ID used across test fixtures. */
export const DEFAULT_REPO_ID = makeRepoId(0);
/** Default ref name used across test fixtures. */
export const DEFAULT_REF_NAME = 'main';
/** Default commit ID used across test fixtures. */
export const DEFAULT_COMMIT_ID = makeCommitId(0);
/** Default object ID used across test fixtures. */
export const DEFAULT_OBJECT_ID = makeObjectId(0);
/** Default blob ID used across test fixtures. */
export const DEFAULT_BLOB_ID = makeBlobId(0);
/** Default toast ID used across test fixtures. */
export const DEFAULT_TOAST_ID = '0';

/**
 * Opens an isolated test IndexedDB database using the application's migrations.
 *
 * @param prefix - Name prefix to identify test suite.
 */
export async function createTestDb(prefix: string): Promise<TestDb> {
	const name = `${prefix}-${crypto.randomUUID()}`;
	const db = await openDB<ArcadiaDbSchema>(name, DATABASE_VERSION, {
		upgrade(database, oldVersion, newVersion, transaction) {
			runMigrations(oldVersion, newVersion ?? DATABASE_VERSION, {
				database,
				transaction
			});
		}
	});

	return {
		db,
		async cleanup() {
			db.close();
			await deleteTestDb(name);
		}
	};
}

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
 * Builds a deterministic {@link RepoId} from a numeric index.
 *
 * @param index - Non-negative integer encoded into the final UUID segment.
 */
export function makeRepoId(index: number): RepoId {
	return v.parse(RepoIdSchema, `01950000-0000-7000-8000-${String(index).padStart(12, '0')}`);
}

/**
 * Builds a deterministic {@link CommitId} from a numeric index.
 *
 * @param index - Non-negative integer encoded into the trailing digest digits.
 */
export function makeCommitId(index: number): CommitId {
	return v.parse(CommitIdSchema, String(index).padStart(64, '0'));
}

/**
 * Builds a deterministic {@link ObjectId} from a numeric index.
 *
 * @param index - Non-negative integer encoded into the trailing digest digits.
 */
export function makeObjectId(index: number): ObjectId {
	return v.parse(ObjectIdSchema, String(index).padStart(64, '0'));
}

/**
 * Builds a deterministic {@link BlobId} from a numeric index.
 *
 * @param index - Non-negative integer encoded into the trailing digest digits.
 */
export function makeBlobId(index: number): BlobId {
	return v.parse(BlobIdSchema, String(index).padStart(64, '0'));
}

/**
 * Creates a {@link Repo} test fixture with sensible defaults.
 *
 * @param overrides - Partial repository fields to override the defaults.
 */
export function makeRepo(overrides: Partial<Repo> = {}): Repo {
	return {
		id: DEFAULT_REPO_ID,
		headRef: DEFAULT_REF_NAME,
		createdAt: 1000,
		updatedAt: 1000,
		...overrides
	};
}

/**
 * Creates a {@link Ref} test fixture with sensible defaults.
 *
 * @param overrides - Partial ref fields to override the defaults.
 */
export function makeRef(overrides: Partial<Ref> = {}): Ref {
	return {
		repoId: DEFAULT_REPO_ID,
		name: DEFAULT_REF_NAME,
		commitId: null,
		...overrides
	};
}

/**
 * Creates a {@link Commit} fixture with sensible defaults.
 *
 * @param overrides - Partial commit fields to override the defaults.
 */
export function makeCommit(overrides: Partial<Commit> = {}): Commit {
	return {
		id: DEFAULT_COMMIT_ID,
		parentId: null,
		treeId: DEFAULT_OBJECT_ID,
		message: 'message',
		createdAt: 1000,
		...overrides
	};
}

/**
 * Creates a `'tree'` {@link GitObject} fixture with sensible defaults.
 *
 * @param overrides - Partial tree object fields to override the defaults.
 */
export function makeTreeObject(overrides: Partial<TreeObject> = {}): GitObject {
	return {
		type: 'tree',
		id: DEFAULT_OBJECT_ID,
		entries: {},
		...overrides
	};
}

/**
 * Creates a `'json'` {@link GitObject} fixture with sensible defaults.
 *
 * @param overrides - Partial JSON object fields to override the defaults.
 */
export function makeJsonObject(overrides: Partial<JsonObject> = {}): GitObject {
	return {
		type: 'json',
		id: DEFAULT_OBJECT_ID,
		data: { name: 'test' },
		...overrides
	};
}

/**
 * Creates a {@link GitObject} fixture with sensible defaults (defaults to a `'json'` object).
 *
 * @param overrides - Partial object fields to override the defaults.
 */
export function makeObject(overrides: Partial<JsonObject> = {}): GitObject {
	return makeJsonObject(overrides);
}

/**
 * Creates a {@link GitBlob} fixture with sensible defaults.
 *
 * @param overrides - Partial blob fields to override the defaults.
 */
export function makeBlob(overrides: Partial<GitBlob> = {}): GitBlob {
	const data = overrides.data ?? new Uint8Array([1, 2, 3, 4]);
	return {
		id: DEFAULT_BLOB_ID,
		mimeType: 'application/octet-stream',
		size: data.byteLength,
		data,
		...overrides
	};
}

/**
 * Creates a toast input fixture omitting `id` for `showToast` calls.
 *
 * @param overrides - Partial toast input fields to override the defaults.
 * @returns An `Omit<Toast, 'id'>` payload with defaults applied for any fields not overriden.
 */
export function makeToastInput(overrides?: Partial<Omit<Toast, 'id'>>): Omit<Toast, 'id'> {
	return {
		kind: 'success',
		message: 'Default toast message.',
		...overrides
	};
}

/**
 * Creates a {@link Toast} fixture with sensible defaults.
 *
 * @param overrides - Partial toast fields to override the defaults.
 * @returns A {@link Toast} object with defaults applied for any fields not overriden.
 */
export function makeToast(overrides?: Partial<Toast>): Toast {
	return {
		id: DEFAULT_TOAST_ID,
		...makeToastInput(overrides),
		...overrides
	};
}
