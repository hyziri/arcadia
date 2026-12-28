/**
 * Content-addressed git service for versioned repositories, refs, commits, objects, and blobs.
 *
 * Orchestrates multi-store transactional workflows across the git persistence layer and
 * provides {@link prepareObjects}, {@link prepareBlobs}, and {@link prepareCommit} to hash
 * blobs, objects, and commits into a {@link CommitInput} before opening an IndexedDB transaction.
 *
 * @example
 * ```ts
 * import { DbStore, withTransaction } from '#lib/db';
 * import { GitService, prepareBlobs, prepareCommit, prepareObjects } from '#lib/service';
 *
 * const git = new GitService(db);
 *
 * // Always hash blobs, objects, and commits BEFORE opening an IndexedDB transaction;
 * // awaiting Web Crypto inside `withTransaction` will auto-commit the transaction early and error.
 * const [blob] = await prepareBlobs([{ mimeType: 'image/png', data: bytes }]);
 * const [jsonObj] = await prepareObjects([{ type: 'json', data: { name: 'Aria' } }]);
 * const [rootTree] = await prepareObjects([
 *     {
 *         type: 'tree',
 *         entries: {
 *             'character.json': { kind: 'object', id: jsonObj.id },
 *             'notes.txt': { kind: 'blob', id: blob.id }
 *         }
 *     }
 * ]);
 * const input = await prepareCommit(
 *     { parentId: null, treeId: rootTree.id, message: 'Initial commit', createdAt: Date.now() },
 *     [rootTree, jsonObj],
 *     [blob]
 * );
 *
 * const stores = [DbStore.Repos, DbStore.Refs, DbStore.Commits, DbStore.Objects, DbStore.Blobs];
 * const [repo, mainRef, commit] = await withTransaction(db, stores, 'readwrite', null, async (tx) => {
 *     const [createdRepo, createdRef] = await git.createRepo(tx);
 *     const createdCommit = await git.createCommit(createdRepo.id, createdRef.name, input, tx);
 *     return [createdRepo, createdRef, createdCommit] as const;
 * });
 * ```
 */

import {
	BlobRepository,
	CommitRepository,
	ObjectRepository,
	RefRepository,
	RepoRepository
} from '#lib/data';
import type { Database, Transaction } from '#lib/db';
import type {
	BlobId,
	Commit,
	CommitId,
	GitBlob,
	GitObject,
	KeysetCursor,
	ObjectId,
	Page,
	Ref,
	RefName,
	Repo,
	RepoId
} from '#lib/model';

import { CommitService } from './commit';
import {
	prepareBlobs,
	prepareCommit,
	prepareObjects,
	type CommitInput,
	type Prepared
} from './prepare';
import { RefService } from './ref';
import { RepoService } from './repo';

export { prepareBlobs, prepareCommit, prepareObjects, type CommitInput, type Prepared };

/**
 * Service coordinating versioned git storage operations across repositories, refs,
 * commits, objects, and blobs.
 *
 * Methods accept an optional {@link Transaction} so callers can compose multiple git
 * operations or domain writes within a single atomic IndexedDB transaction.
 */
export class GitService {
	private readonly repos: RepoRepository;
	private readonly refs: RefRepository;
	private readonly commits: CommitRepository;
	private readonly objects: ObjectRepository;
	private readonly blobs: BlobRepository;
	private readonly repoService: RepoService;
	private readonly refService: RefService;
	private readonly commitService: CommitService;

	/**
	 * Creates a new {@link GitService} bound to the given database instance.
	 *
	 * @param db - Open IndexedDB database instance.
	 */
	constructor(db: Database) {
		this.repos = new RepoRepository(db);
		this.refs = new RefRepository(db);
		this.commits = new CommitRepository(db);
		this.objects = new ObjectRepository(db);
		this.blobs = new BlobRepository(db);
		this.repoService = new RepoService(db, this.repos, this.refs);
		this.refService = new RefService(db, this.repos, this.refs, this.commits);
		this.commitService = new CommitService(
			db,
			this.refs,
			this.commits,
			this.objects,
			this.blobs
		);
	}

	/**
	 * Creates a new repository with a default head ref of `"main"`.
	 *
	 * Persists both the repository metadata and an initial `"main"` ref with `commitId`
	 * set to `null` atomically.
	 *
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @returns A tuple of the newly created {@link Repo} and its default `"main"` {@link Ref}.
	 * @throws {ValidationError} If generated repository or ref records fail schema validation.
	 * @throws {DatabaseError} If a supplied `transaction` lacks the required mode or stores, or the IndexedDB write fails.
	 */
	async createRepo(transaction?: Transaction<'readwrite'>): Promise<[Repo, Ref]> {
		return this.repoService.createRepo(transaction);
	}

	/**
	 * Forks an existing repository by creating a new repository with copies of all source refs.
	 *
	 * Commits, objects, and blobs are stored globally and shared by reference rather than
	 * duplicated, so the forked repository's refs point to the same commit IDs as the source.
	 *
	 * @param repoId - Identifier of the source repository to fork.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @returns The newly created forked {@link Repo} record.
	 * @throws {NotFoundError} If no repository with `repoId` exists.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required mode or stores, or the IndexedDB operation fails.
	 */
	async forkRepo(repoId: RepoId, transaction?: Transaction<'readwrite'>): Promise<Repo> {
		return this.repoService.forkRepo(repoId, transaction);
	}

	/**
	 * Creates a new branch ref pointing to the same commit as `sourceRefName` (or the repository's
	 * active `headRef` when `sourceRefName` is omitted).
	 *
	 * Does not modify the repository's active `headRef`.
	 *
	 * @param repoId - Identifier of the repository to create the ref in.
	 * @param refName - Name of the ref to create (e.g. `"draft"`).
	 * @param sourceRefName - Optional existing ref to branch from (defaults to the repository's active `headRef`).
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @returns The newly created {@link Ref} record.
	 * @throws {ValidationError} If `refName` fails schema validation.
	 * @throws {NotFoundError} If the repository or source ref does not exist.
	 * @throws {ConflictError} If a ref with the same name already exists in the repository, or the source ref has no commit history.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required mode or stores, or the IndexedDB operation fails.
	 */
	async createRef(
		repoId: RepoId,
		refName: string,
		sourceRefName?: RefName,
		transaction?: Transaction<'readwrite'>
	): Promise<Ref> {
		return this.refService.createRef(repoId, refName, sourceRefName, transaction);
	}

	/**
	 * Atomically persists a commit along with its new or modified objects and blobs,
	 * advancing the target ref to the new commit.
	 *
	 * Enforces append-only ref advancement (`commit.parentId` must match the ref's current
	 * head) and verifies that `commit.treeId` and all newly supplied objects and blobs form a
	 * complete, reachable graph. Use {@link prepareCommit} before opening a transaction to
	 * construct `input` with valid content-addressed IDs.
	 *
	 * @param repoId - Identifier of the repository containing `refName`.
	 * @param refName - Name of the ref to advance to the new commit.
	 * @param input - Commit and any new or modified objects and blobs to persist.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @returns The persisted {@link Commit} record.
	 * @throws {NotFoundError} If the target ref or any externally referenced tree, object, or blob does not exist.
	 * @throws {ConflictError} If `commit.parentId` does not match the target ref's current `commitId`.
	 * @throws {ValidationError} If `input` records were not created with {@link prepareCommit}, `commit.treeId` is not a tree object, or `input` contains unreachable objects or blobs.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required mode or stores, an existing record with the same ID has differing data, or the IndexedDB operation fails.
	 */
	async createCommit(
		repoId: RepoId,
		refName: RefName,
		input: CommitInput,
		transaction?: Transaction<'readwrite'>
	): Promise<Commit> {
		return this.commitService.createCommit(repoId, refName, input, transaction);
	}

	/**
	 * Retrieves a {@link Repo} record by ID.
	 *
	 * @param repoId - Identifier of the repository to retrieve.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns The {@link Repo} record, or `null` if not found.
	 * @throws {DatabaseError} If the stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async getRepo(repoId: RepoId, transaction?: Transaction): Promise<Repo | null> {
		return this.repos.get(repoId, transaction);
	}

	/**
	 * Retrieves a batch of {@link Repo} records by IDs.
	 *
	 * @param repoIds - Identifiers of the repositories to retrieve.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns A map of {@link RepoId} to {@link Repo} records for matching repos found (missing IDs are omitted).
	 * @throws {ValidationError} If the number of unique `repoIds` exceeds the maximum batch size.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async getManyRepos(repoIds: RepoId[], transaction?: Transaction): Promise<Map<RepoId, Repo>> {
		return this.repos.getMany(repoIds, transaction);
	}

	/**
	 * Retrieves a {@link Ref} record by repository ID and ref name.
	 *
	 * @param repoId - Identifier of the repository containing the ref.
	 * @param refName - Name of the ref to retrieve.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns The {@link Ref} record, or `null` if not found.
	 * @throws {DatabaseError} If the stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async getRef(repoId: RepoId, refName: RefName, transaction?: Transaction): Promise<Ref | null> {
		return this.refs.get(repoId, refName, transaction);
	}

	/**
	 * Retrieves a paginated slice of {@link Ref} records belonging to a repository.
	 *
	 * @param repoId - Identifier of the repository whose refs to list.
	 * @param cursor - Optional keyset cursor for forward or backward pagination.
	 * @param limit - Optional maximum number of refs to return per page.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns A {@link Page} of {@link Ref} records and pagination cursors.
	 * @throws {ValidationError} If `cursor` or `limit` is invalid.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async getPaginatedRefs(
		repoId: RepoId,
		cursor?: KeysetCursor<RefName>,
		limit?: number,
		transaction?: Transaction
	): Promise<Page<Ref, RefName>> {
		return this.refs.getPaginated(repoId, cursor, limit, transaction);
	}

	/**
	 * Retrieves a {@link Commit} record by ID.
	 *
	 * @param commitId - Content-addressed identifier of the commit to retrieve.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns The {@link Commit} record, or `null` if not found.
	 * @throws {DatabaseError} If the stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async getCommit(commitId: CommitId, transaction?: Transaction): Promise<Commit | null> {
		return this.commits.get(commitId, transaction);
	}

	/**
	 * Walks and retrieves the ancestor chain starting at `commitId`.
	 *
	 * @param commitId - Starting commit ID to walk ancestors from.
	 * @param limit - Optional maximum number of commits to return.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns Ordered list of {@link Commit} records beginning with the commit for `commitId`, followed by its ancestors in reverse chronological parent order.
	 * @throws {ValidationError} If `limit` is invalid.
	 * @throws {DatabaseError} If a stored record fails schema validation, a cycle or missing ancestor is detected, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async getCommitAncestors(
		commitId: CommitId,
		limit?: number,
		transaction?: Transaction
	): Promise<Commit[]> {
		return this.commits.getAncestors(commitId, limit, transaction);
	}

	/**
	 * Retrieves a {@link GitObject} node by ID.
	 *
	 * @param objectId - Content-addressed identifier of the object to retrieve.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns The {@link GitObject} record, or `null` if not found.
	 * @throws {DatabaseError} If the stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async getObject(objectId: ObjectId, transaction?: Transaction): Promise<GitObject | null> {
		return this.objects.get(objectId, transaction);
	}

	/**
	 * Retrieves a {@link GitBlob} payload by ID.
	 *
	 * @param blobId - Content-addressed identifier of the blob to retrieve.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns The {@link GitBlob} record, or `null` if not found.
	 * @throws {DatabaseError} If the stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async getBlob(blobId: BlobId, transaction?: Transaction): Promise<GitBlob | null> {
		return this.blobs.get(blobId, transaction);
	}

	/**
	 * Retrieves a batch of {@link GitObject} nodes by IDs.
	 *
	 * @param objectIds - Content-addressed identifiers of the objects to retrieve.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns A map of {@link ObjectId} to {@link GitObject} records for matching objects found (missing IDs are omitted).
	 * @throws {ValidationError} If the number of unique `objectIds` exceeds the maximum batch size.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async getManyObjects(
		objectIds: ObjectId[],
		transaction?: Transaction
	): Promise<Map<ObjectId, GitObject>> {
		return this.objects.getMany(objectIds, transaction);
	}

	/**
	 * Retrieves a batch of {@link GitBlob} payloads by IDs.
	 *
	 * @param blobIds - Content-addressed identifiers of the blobs to retrieve.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns A map of {@link BlobId} to {@link GitBlob} records for matching blobs found (missing IDs are omitted).
	 * @throws {ValidationError} If the number of unique `blobIds` exceeds the maximum batch size.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async getManyBlobs(
		blobIds: BlobId[],
		transaction?: Transaction
	): Promise<Map<BlobId, GitBlob>> {
		return this.blobs.getMany(blobIds, transaction);
	}

	/**
	 * Updates the repository's active `headRef` to point to an existing ref.
	 *
	 * Refreshes the repository's `updatedAt` timestamp.
	 *
	 * @param repoId - Identifier of the repository to update.
	 * @param refName - Name of an existing ref in the repository to set as `headRef`.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @returns The updated {@link Repo} record.
	 * @throws {NotFoundError} If the repository or target ref does not exist.
	 * @throws {ValidationError} If the updated repository fails schema validation.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required mode or stores, or the IndexedDB operation fails.
	 */
	async setHeadRef(
		repoId: RepoId,
		refName: RefName,
		transaction?: Transaction<'readwrite'>
	): Promise<Repo> {
		return this.repoService.setHeadRef(repoId, refName, transaction);
	}

	/**
	 * Rewinds or updates a ref's `commitId` to an ancestor of its current head commit.
	 *
	 * Any commits, objects, or blobs no longer reachable from any ref become eligible for
	 * deferred garbage collection.
	 *
	 * @param repoId - Identifier of the repository containing `refName`.
	 * @param refName - Name of the ref to update.
	 * @param commitId - Target commit ID to point the ref to.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @returns The updated {@link Ref} record.
	 * @throws {NotFoundError} If the target commit or ref does not exist.
	 * @throws {ConflictError} If the ref has no commit history or `commitId` is not an ancestor of the ref's head commit.
	 * @throws {ValidationError} If the updated ref fails schema validation.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required mode or stores, or the IndexedDB operation fails.
	 */
	async setHeadCommit(
		repoId: RepoId,
		refName: RefName,
		commitId: CommitId,
		transaction?: Transaction<'readwrite'>
	): Promise<Ref> {
		return this.refService.setHeadCommit(repoId, refName, commitId, transaction);
	}

	/**
	 * Fast-forwards `targetRefName` to the head commit of `sourceRefName`.
	 *
	 * Preserves `sourceRefName` and does not trigger garbage collection as all commits, objects,
	 * and blobs remain reachable from `targetRefName`.
	 *
	 * @param repoId - Identifier of the repository containing `sourceRefName` and `targetRefName`.
	 * @param sourceRefName - Name of the ref to merge from.
	 * @param targetRefName - Name of the ref to merge into.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @returns The updated {@link Ref} record for `targetRefName`.
	 * @throws {NotFoundError} If the repository or either ref does not exist.
	 * @throws {ConflictError} If `sourceRefName` equals `targetRefName`, either ref has no commit history, or `targetRefName` is not an ancestor of `sourceRefName`'s head commit.
	 * @throws {ValidationError} If the updated ref fails schema validation.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required mode or stores, or the IndexedDB operation fails.
	 */
	async mergeRef(
		repoId: RepoId,
		sourceRefName: RefName,
		targetRefName: RefName,
		transaction?: Transaction<'readwrite'>
	): Promise<Ref> {
		return this.refService.mergeRef(repoId, sourceRefName, targetRefName, transaction);
	}

	/**
	 * Squashes commits from `sourceRefName` ahead of `targetRefName` into a single new commit on
	 * `targetRefName` and deletes `sourceRefName`.
	 *
	 * Any intermediate commits, objects, or blobs no longer reachable from any ref become
	 * eligible for deferred garbage collection.
	 *
	 * Does not accept a caller-supplied transaction because {@link prepareCommit} hashes the
	 * squashed commit via Web Crypto between reading the source ref and persisting the update,
	 * which would auto-commit an open IndexedDB transaction and throw an error.
	 *
	 * @param repoId - Identifier of the repository containing `sourceRefName` and `targetRefName`.
	 * @param sourceRefName - Name of the ref to squash from.
	 * @param targetRefName - Name of the ref to squash into.
	 * @returns The updated {@link Ref} record for `targetRefName`.
	 * @throws {NotFoundError} If the repository, either ref, or source commit does not exist.
	 * @throws {ConflictError} If `sourceRefName` equals `targetRefName`, `sourceRefName` is the repository's active `headRef`, either ref has no commit history, or `targetRefName` is not an ancestor of `sourceRefName`'s head commit.
	 * @throws {ValidationError} If commit preparation, the new commit, or updated ref fails schema validation.
	 * @throws {DatabaseError} If a stored record fails schema validation or the IndexedDB operation fails.
	 * @throws {CryptoError} If the Web Crypto API is unavailable or SHA-256 hashing fails.
	 */
	async squashRef(repoId: RepoId, sourceRefName: RefName, targetRefName: RefName): Promise<Ref> {
		return this.refService.squashRef(repoId, sourceRefName, targetRefName);
	}

	/**
	 * Deletes a non-active branch ref from a repository.
	 *
	 * Any commits, objects, or blobs only reachable from the deleted ref become eligible
	 * for deferred garbage collection.
	 *
	 * @param repoId - Identifier of the repository containing `refName`.
	 * @param refName - Name of the ref to delete (must not be the repository's active `headRef`).
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @throws {NotFoundError} If the repository or ref does not exist.
	 * @throws {ConflictError} If `refName` is currently the repository's active `headRef`.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required mode or stores, or the IndexedDB operation fails.
	 */
	async deleteRef(
		repoId: RepoId,
		refName: RefName,
		transaction?: Transaction<'readwrite'>
	): Promise<void> {
		return this.refService.deleteRef(repoId, refName, transaction);
	}

	/**
	 * Deletes a repository and all of its associated refs.
	 *
	 * Commits, objects, and blobs that were only reachable from the deleted repository's
	 * refs become eligible for deferred garbage collection without affecting shared history
	 * in other repositories.
	 *
	 * @param repoId - Identifier of the repository to delete.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @throws {NotFoundError} If no repository with `repoId` exists.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required mode or stores, or the IndexedDB operation fails.
	 */
	async deleteRepo(repoId: RepoId, transaction?: Transaction<'readwrite'>): Promise<void> {
		return this.repoService.deleteRepo(repoId, transaction);
	}
}
