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

/** Typed `idb` schema for Arcadia's IndexedDB object stores. */
export interface ArcadiaDbSchema extends DBSchema {
	repos: {
		key: RepoId;
		value: Repo;
		indexes: {
			'by-updated-at': number;
		};
	};
	refs: {
		key: [RepoId, string];
		value: Ref;
		indexes: {
			'by-repo': RepoId;
			'by-commit': CommitId;
		};
	};
	commits: {
		key: CommitId;
		value: Commit;
		indexes: {
			'by-parent': CommitId;
			'by-tree': ObjectId;
		};
	};
	objects: {
		key: ObjectId;
		value: GitObject;
	};
	blobs: {
		key: BlobId;
		value: GitBlob;
	};
}
