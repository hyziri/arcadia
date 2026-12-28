/**
 * Deterministic identifier builders and fixture factories for git storage tests.
 *
 * Provides default identifiers, schema-validated ID builders, and factory
 * functions for constructing {@link Repo}, {@link Ref}, {@link Commit},
 * {@link GitObject}, and {@link GitBlob} fixtures with optional overrides.
 */

import * as v from 'valibot';

import { DbStore, type Database } from '#lib/db';
import {
	BlobIdSchema,
	CommitIdSchema,
	ObjectIdSchema,
	RefNameSchema,
	RepoIdSchema,
	TimestampSchema,
	type BlobId,
	type Commit,
	type CommitId,
	type GitBlob,
	type GitJsonObject,
	type GitObject,
	type GitTreeObject,
	type ObjectId,
	type Ref,
	type RefName,
	type Repo,
	type RepoId,
	type Timestamp
} from '#lib/model';

/** Default repository ID used across test fixtures. */
export const DEFAULT_REPO_ID = makeRepoId(0);
/** Default ref name used across test fixtures. */
export const DEFAULT_REF_NAME = v.parse(RefNameSchema, 'main');
/** Default commit ID used across test fixtures. */
export const DEFAULT_COMMIT_ID = makeCommitId(0);
/** Default object ID used across test fixtures. */
export const DEFAULT_OBJECT_ID = makeObjectId(0);
/** Default blob ID used across test fixtures. */
export const DEFAULT_BLOB_ID = makeBlobId(0);
/** Default Unix epoch timestamp in milliseconds used across test fixtures. */
export const DEFAULT_TIMESTAMP = makeTimestamp(1000);

/**
 * Builds a deterministic {@link RepoId} from a numeric index.
 *
 * @param index - Non-negative integer encoded into the final UUID segment.
 * @returns A schema-validated {@link RepoId}.
 * @throws {v.ValiError} If `index` cannot be formatted as a valid UUID.
 */
export function makeRepoId(index: number): RepoId {
	return v.parse(RepoIdSchema, `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`);
}

/**
 * Builds a deterministic {@link RefName} from a numeric index.
 *
 * @param index - Non-negative integer encoded into the ref name.
 * @returns A schema-validated {@link RefName}.
 */
export function makeRefName(index: number): RefName {
	return v.parse(RefNameSchema, `ref-${index}`);
}

/**
 * Builds a deterministic {@link CommitId} from a numeric index.
 *
 * @param index - Non-negative integer encoded into the trailing digest digits.
 * @returns A schema-validated {@link CommitId}.
 * @throws {v.ValiError} If `index` cannot be formatted as a valid 64-character hex digest.
 */
export function makeCommitId(index: number): CommitId {
	return v.parse(CommitIdSchema, String(index).padStart(64, '0'));
}

/**
 * Builds a deterministic {@link ObjectId} from a numeric index.
 *
 * @param index - Non-negative integer encoded into the trailing digest digits.
 * @returns A schema-validated {@link ObjectId}.
 * @throws {v.ValiError} If `index` cannot be formatted as a valid 64-character hex digest.
 */
export function makeObjectId(index: number): ObjectId {
	return v.parse(ObjectIdSchema, String(index).padStart(64, '0'));
}

/**
 * Builds a deterministic {@link BlobId} from a numeric index.
 *
 * @param index - Non-negative integer encoded into the trailing digest digits.
 * @returns A schema-validated {@link BlobId}.
 * @throws {v.ValiError} If `index` cannot be formatted as a valid 64-character hex digest.
 */
export function makeBlobId(index: number): BlobId {
	return v.parse(BlobIdSchema, String(index).padStart(64, '0'));
}

/**
 * Builds a deterministic {@link Timestamp} from a millisecond epoch value.
 *
 * @param value - Non-negative integer Unix epoch timestamp in milliseconds.
 * @returns A schema-validated {@link Timestamp}.
 * @throws {v.ValiError} If `value` is not a valid millisecond timestamp.
 */
export function makeTimestamp(value: number): Timestamp {
	return v.parse(TimestampSchema, value);
}

/**
 * Creates a {@link Repo} test fixture with sensible defaults.
 *
 * @param overrides - Partial repository fields to override the defaults.
 * @returns A {@link Repo} fixture with defaults applied for any fields not overridden.
 */
export function makeRepo(overrides: Partial<Repo> = {}): Repo {
	return {
		id: DEFAULT_REPO_ID,
		headRef: DEFAULT_REF_NAME,
		createdAt: DEFAULT_TIMESTAMP,
		updatedAt: DEFAULT_TIMESTAMP,
		...overrides
	};
}

/**
 * Creates a {@link Ref} test fixture with sensible defaults.
 *
 * @param overrides - Partial ref fields to override the defaults.
 * @returns A {@link Ref} fixture with defaults applied for any fields not overridden.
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
 * Creates a commit input fixture omitting `id` for {@link prepareCommit} calls.
 *
 * @param overrides - Partial commit input fields to override the defaults.
 * @returns An `Omit<Commit, 'id'>` payload with defaults applied for any fields not overridden.
 */
export function makeCommitInput(overrides: Partial<Omit<Commit, 'id'>> = {}): Omit<Commit, 'id'> {
	return {
		parentId: null,
		treeId: DEFAULT_OBJECT_ID,
		message: 'message',
		createdAt: DEFAULT_TIMESTAMP,
		...overrides
	};
}

/**
 * Creates a {@link Commit} fixture with sensible defaults.
 *
 * @param overrides - Partial commit fields to override the defaults.
 * @returns A {@link Commit} fixture with defaults applied for any fields not overridden.
 */
export function makeCommit(overrides: Partial<Commit> = {}): Commit {
	return {
		id: DEFAULT_COMMIT_ID,
		...makeCommitInput(overrides),
		...overrides
	};
}

/**
 * Creates a `'tree'` object input fixture omitting `id` for {@link prepareCommit} calls.
 *
 * @param overrides - Partial tree object input fields to override the defaults.
 * @returns An `Omit<GitTreeObject, 'id'>` payload with defaults applied for any fields not overridden.
 */
export function makeTreeObjectInput(
	overrides: Partial<Omit<GitTreeObject, 'id'>> = {}
): Omit<GitTreeObject, 'id'> {
	return {
		type: 'tree',
		entries: {},
		...overrides
	};
}

/**
 * Creates a `'tree'` {@link GitObject} fixture with sensible defaults.
 *
 * @param overrides - Partial tree object fields to override the defaults.
 * @returns A `'tree'` {@link GitObject} fixture with defaults applied for any fields not overridden.
 */
export function makeTreeObject(overrides: Partial<GitTreeObject> = {}): GitObject {
	return {
		id: DEFAULT_OBJECT_ID,
		...makeTreeObjectInput(overrides),
		...overrides
	};
}

/**
 * Creates a `'json'` object input fixture omitting `id` for {@link prepareCommit} calls.
 *
 * @param overrides - Partial JSON object input fields to override the defaults.
 * @returns An `Omit<GitJsonObject, 'id'>` payload with defaults applied for any fields not overridden.
 */
export function makeJsonObjectInput(
	overrides: Partial<Omit<GitJsonObject, 'id'>> = {}
): Omit<GitJsonObject, 'id'> {
	return {
		type: 'json',
		data: { name: 'test' },
		...overrides
	};
}

/**
 * Creates a `'json'` {@link GitObject} fixture with sensible defaults.
 *
 * @param overrides - Partial JSON object fields to override the defaults.
 * @returns A `'json'` {@link GitObject} fixture with defaults applied for any fields not overridden.
 */
export function makeJsonObject(overrides: Partial<GitJsonObject> = {}): GitObject {
	return {
		id: DEFAULT_OBJECT_ID,
		...makeJsonObjectInput(overrides),
		...overrides
	};
}

/**
 * Creates a {@link GitObject} fixture with sensible defaults (defaults to a `'json'` object).
 *
 * @param overrides - Partial object fields to override the defaults.
 * @returns A {@link GitObject} fixture with defaults applied for any fields not overridden.
 */
export function makeObject(overrides: Partial<GitJsonObject> = {}): GitObject {
	return makeJsonObject(overrides);
}

/**
 * Creates a {@link GitBlob} input fixture omitting `id` for {@link prepareCommit} calls.
 *
 * @param overrides - Partial blob input fields to override the defaults.
 * @returns An `Omit<GitBlob, 'id'>` payload with defaults applied for any fields not overridden.
 */
export function makeBlobInput(overrides: Partial<Omit<GitBlob, 'id'>> = {}): Omit<GitBlob, 'id'> {
	const data = overrides.data ?? new Uint8Array([1, 2, 3, 4]);
	return {
		mimeType: 'application/octet-stream',
		data,
		...overrides
	};
}

/**
 * Creates a {@link GitBlob} fixture with sensible defaults.
 *
 * @param overrides - Partial blob fields to override the defaults.
 * @returns A {@link GitBlob} fixture with defaults applied for any fields not overridden.
 */
export function makeBlob(overrides: Partial<GitBlob> = {}): GitBlob {
	return {
		id: DEFAULT_BLOB_ID,
		...makeBlobInput(overrides),
		...overrides
	};
}

/**
 * Seeds a {@link Repo} and an initial {@link Ref} pointing to `commitId` into IndexedDB.
 *
 * @param db - Open IndexedDB database instance.
 * @param options - Optional repository and ref overrides.
 * @param options.repoId - Repository ID to seed (defaults to {@link DEFAULT_REPO_ID}).
 * @param options.refName - Ref name to seed and set as `headRef` (defaults to {@link DEFAULT_REF_NAME}).
 * @param options.commitId - Target commit ID for the seeded ref (defaults to `null`).
 * @param options.repoOverrides - Additional {@link Repo} field overrides (such as `headRef` or timestamps).
 * @returns Tuple of the persisted `[Repo, Ref]` fixtures.
 */
export async function seedRepoAndRef(
	db: Database,
	options: {
		repoId?: RepoId;
		refName?: RefName;
		commitId?: CommitId | null;
		repoOverrides?: Partial<Repo>;
	} = {}
): Promise<[Repo, Ref]> {
	const repoId = options.repoId ?? DEFAULT_REPO_ID;
	const refName = options.refName ?? DEFAULT_REF_NAME;
	const commitId = options.commitId ?? null;
	const repo = makeRepo({ id: repoId, headRef: refName, ...options.repoOverrides });
	const ref = makeRef({ repoId, name: refName, commitId });
	await Promise.all([db.add(DbStore.Repos, repo), db.add(DbStore.Refs, ref)]);
	return [repo, ref];
}
