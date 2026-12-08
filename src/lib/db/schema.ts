/**
 * IndexedDB schema definitions for Arcadia's local-first storage.
 *
 * Maps object store names to their primary key types, stored record shapes,
 * and secondary indexes used by `idb` for compile-time query typing.
 */

import type { DBSchema } from 'idb';

import type {
	BlobId,
	Commit,
	CommitId,
	GitBlob,
	GitObject,
	ObjectId,
	Ref,
	Repo,
	RepoId
} from '#lib/model';

/** IndexedDB object store names for Arcadia's local storage. */
export const DbStore = {
	Repos: 'repos',
	Refs: 'refs',
	Commits: 'commits',
	Objects: 'objects',
	Blobs: 'blobs'
} as const;

/** Union of valid IndexedDB object store names. */
export type DbStore = (typeof DbStore)[keyof typeof DbStore];

/** Typed `idb` schema for Arcadia's IndexedDB object stores. */
export interface ArcadiaDbSchema extends DBSchema {
	[DbStore.Repos]: {
		key: RepoId;
		value: Repo;
		indexes: {
			'by-updated-at': number;
		};
	};
	[DbStore.Refs]: {
		key: [RepoId, string];
		value: Ref;
		indexes: {
			'by-repo': RepoId;
			'by-commit': CommitId;
		};
	};
	[DbStore.Commits]: {
		key: CommitId;
		value: Commit;
		indexes: {
			'by-parent': CommitId;
			'by-tree': ObjectId;
		};
	};
	[DbStore.Objects]: {
		key: ObjectId;
		value: GitObject;
	};
	[DbStore.Blobs]: {
		key: BlobId;
		value: GitBlob;
	};
}
