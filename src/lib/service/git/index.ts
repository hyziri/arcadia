/**
 * Content-addressed git service for versioned repositories, refs, commits, objects, and blobs.
 *
 * Orchestrates multi-store transactional workflows across the git persistence layer and
 * provides {@link prepareObjects}, {@link prepareBlobs}, and {@link prepareCommit} to hash
 * blobs, objects, and commits into a {@link CommitInput} before opening an IndexedDB transaction.
 */

import {
	BlobRepository,
	CommitRepository,
	ObjectRepository,
	RefRepository,
	RepoRepository
} from '#lib/data';
import type { Database, Transaction } from '#lib/db';
import type { Commit, CommitId, Ref, RefName, Repo, RepoId } from '#lib/model';

import {
	CommitService,
	prepareBlobs,
	prepareCommit,
	prepareObjects,
	type CommitInput,
	type Prepared
} from './commit';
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
	 * @param id - Identifier of the source repository to fork.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @returns The newly created forked {@link Repo} record.
	 * @throws {NotFoundError} If no repository with `id` exists.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required mode or stores, or the IndexedDB operation fails.
	 */
	async forkRepo(id: RepoId, transaction?: Transaction<'readwrite'>): Promise<Repo> {
		return this.repoService.forkRepo(id, transaction);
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
	 * @param id - Identifier of the repository containing `refName`.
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
		id: RepoId,
		refName: RefName,
		input: CommitInput,
		transaction?: Transaction<'readwrite'>
	): Promise<Commit> {
		return this.commitService.createCommit(id, refName, input, transaction);
	}

	/**
	 * Retrieves a {@link Repo} record by ID.
	 *
	 * @param id - Identifier of the repository to retrieve.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns The {@link Repo} record, or `null` if not found.
	 * @throws {DatabaseError} If the stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async getRepo(id: RepoId, transaction?: Transaction): Promise<Repo | null> {
		return this.repos.get(id, transaction);
	}

	/**
	 * Retrieves a batch of {@link Repo} records by IDs.
	 *
	 * @param ids - Identifiers of the repositories to retrieve.
	 * @param transaction - Optional caller-owned transaction to use.
	 * @returns A map of {@link RepoId} to {@link Repo} records for matching repos found (missing IDs are omitted).
	 * @throws {ValidationError} If the number of unique `ids` exceeds the maximum batch size.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required store, or the IndexedDB read fails.
	 */
	async getManyRepos(ids: RepoId[], transaction?: Transaction): Promise<Map<RepoId, Repo>> {
		return this.repos.getMany(ids, transaction);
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
	 * Updates the repository's active `headRef` to point to an existing ref.
	 *
	 * Refreshes the repository's `updatedAt` timestamp.
	 *
	 * @param id - Identifier of the repository to update.
	 * @param refName - Name of an existing ref in the repository to set as `headRef`.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @returns The updated {@link Repo} record.
	 * @throws {NotFoundError} If the repository or target ref does not exist.
	 * @throws {ValidationError} If the updated repository fails schema validation.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required mode or stores, or the IndexedDB operation fails.
	 */
	async setHeadRef(
		id: RepoId,
		refName: RefName,
		transaction?: Transaction<'readwrite'>
	): Promise<Repo> {
		return this.repoService.setHeadRef(id, refName, transaction);
	}

	/**
	 * Deletes a repository and all of its associated refs.
	 *
	 * Commits, objects, and blobs that were only reachable from the deleted repository's
	 * refs become eligible for deferred garbage collection without affecting shared history
	 * in other repositories.
	 *
	 * @param id - Identifier of the repository to delete.
	 * @param transaction - Optional caller-owned readwrite transaction to use.
	 * @throws {NotFoundError} If no repository with `id` exists.
	 * @throws {DatabaseError} If a stored record fails schema validation, a supplied `transaction` lacks the required mode or stores, or the IndexedDB operation fails.
	 */
	async deleteRepo(id: RepoId, transaction?: Transaction<'readwrite'>): Promise<void> {
		return this.repoService.deleteRepo(id, transaction);
	}
}
