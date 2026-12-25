/**
 * Deterministic identifier builders and fixture factories for git storage tests.
 *
 * Provides default identifiers, schema-validated ID builders, and factory
 * functions for constructing {@link Repo}, {@link Ref}, {@link Commit},
 * {@link GitObject}, and {@link GitBlob} fixtures with optional overrides.
 */

import * as v from 'valibot';

import {
	BlobIdSchema,
	CommitIdSchema,
	ObjectIdSchema,
	RefNameSchema,
	RepoIdSchema,
	type BlobId,
	type Commit,
	type CommitId,
	type GitBlob,
	type GitObject,
	type ObjectId,
	type Ref,
	type RefName,
	type Repo,
	type RepoId
} from '#lib/model';

type TreeObject = Extract<GitObject, { type: 'tree' }>;
type JsonObject = Extract<GitObject, { type: 'json' }>;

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

/**
 * Builds a deterministic {@link RepoId} from a numeric index.
 *
 * @param index - Non-negative integer encoded into the final UUID segment.
 * @returns A schema-validated {@link RepoId}.
 * @throws {v.ValiError} If `index` cannot be formatted as a valid UUID.
 */
export function makeRepoId(index: number): RepoId {
	return v.parse(RepoIdSchema, `01950000-0000-7000-8000-${String(index).padStart(12, '0')}`);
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
 * Creates a {@link Repo} test fixture with sensible defaults.
 *
 * @param overrides - Partial repository fields to override the defaults.
 * @returns A {@link Repo} fixture with defaults applied for any fields not overridden.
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
 * Creates a {@link Commit} fixture with sensible defaults.
 *
 * @param overrides - Partial commit fields to override the defaults.
 * @returns A {@link Commit} fixture with defaults applied for any fields not overridden.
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
 * @returns A `'tree'` {@link GitObject} fixture with defaults applied for any fields not overridden.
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
 * @returns A `'json'` {@link GitObject} fixture with defaults applied for any fields not overridden.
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
 * @returns A {@link GitObject} fixture with defaults applied for any fields not overridden.
 */
export function makeObject(overrides: Partial<JsonObject> = {}): GitObject {
	return makeJsonObject(overrides);
}

/**
 * Creates a {@link GitBlob} fixture with sensible defaults.
 *
 * @param overrides - Partial blob fields to override the defaults.
 * @returns A {@link GitBlob} fixture with defaults applied for any fields not overridden.
 */
export function makeBlob(overrides: Partial<GitBlob> = {}): GitBlob {
	const data = overrides.data ?? new Uint8Array([1, 2, 3, 4]);
	return {
		id: DEFAULT_BLOB_ID,
		mimeType: 'application/octet-stream',
		data,
		...overrides
	};
}
