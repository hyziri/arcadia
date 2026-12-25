/**
 * Content-addressed git service for versioned repositories, refs, commits, objects, and blobs.
 *
 * Orchestrates multi-store transactional workflows across the git persistence layer and
 * provides {@link prepareObjects}, {@link prepareBlobs}, and {@link prepareCommit} to hash
 * blobs, objects, and commits into a {@link CommitInput} before opening an IndexedDB transaction.
 */

import { BlobRepository, CommitRepository, ObjectRepository, RefRepository } from '#lib/data';
import type { Database, Transaction } from '#lib/db';
import type { Commit, CommitId, RefName, RepoId } from '#lib/model';

import {
	CommitService,
	prepareBlobs,
	prepareCommit,
	prepareObjects,
	type CommitInput,
	type Prepared
} from './commit';

export { prepareBlobs, prepareCommit, prepareObjects, type CommitInput, type Prepared };

/**
 * Service coordinating versioned git storage operations across repositories, refs,
 * commits, objects, and blobs.
 *
 * Methods accept an optional {@link Transaction} so callers can compose multiple git
 * operations or domain writes within a single atomic IndexedDB transaction.
 */
export class GitService {
	private readonly refs: RefRepository;
	private readonly commits: CommitRepository;
	private readonly objects: ObjectRepository;
	private readonly blobs: BlobRepository;
	private readonly commitService: CommitService;

	/**
	 * Creates a new {@link GitService} bound to the given database instance.
	 *
	 * @param db - Open IndexedDB database instance.
	 */
	constructor(db: Database) {
		this.refs = new RefRepository(db);
		this.commits = new CommitRepository(db);
		this.objects = new ObjectRepository(db);
		this.blobs = new BlobRepository(db);
		this.commitService = new CommitService(
			db,
			this.refs,
			this.commits,
			this.objects,
			this.blobs
		);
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
}
