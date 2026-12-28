/**
 * Internal branch ref service for {@link GitService}.
 */

import * as v from 'valibot';

import {
	MAX_ANCESTOR_LIMIT,
	type CommitRepository,
	type RefRepository,
	type RepoRepository
} from '#lib/data';
import { DbStore, withTransaction, type Database, type Transaction } from '#lib/db';
import { ConflictError, NotFoundError, summarizeIssues, ValidationError } from '#lib/error';
import {
	nowTimestamp,
	RefNameSchema,
	type CommitId,
	type Ref,
	type RefName,
	type RepoId
} from '#lib/model';

import { prepareCommit } from './prepare';

/** Coordinates branch ref creation, head-commit rewinding, and deletion. */
export class RefService {
	constructor(
		private readonly db: Database,
		private readonly repos: RepoRepository,
		private readonly refs: RefRepository,
		private readonly commits: CommitRepository
	) {}

	/** Creates a new branch ref pointing to `sourceRefName` (or the repository's active `headRef`). */
	async createRef(
		repoId: RepoId,
		refName: string,
		sourceRefName?: RefName,
		transaction?: Transaction<'readwrite'>
	): Promise<Ref> {
		const refNameResult = v.safeParse(RefNameSchema, refName);
		if (!refNameResult.success) {
			throw new ValidationError('Invalid ref name', {
				cause: summarizeIssues(refNameResult.issues)
			});
		}
		const validRefName = refNameResult.output;

		return withTransaction(
			this.db,
			[DbStore.Refs, DbStore.Repos],
			'readwrite',
			transaction ?? null,
			async (tx) => {
				const repo = await this.repos.get(repoId, tx);
				if (repo === null) {
					throw new NotFoundError(`Repo (${repoId}) not found`);
				}

				const existingRef = await this.refs.get(repoId, validRefName, tx);
				if (existingRef !== null) {
					throw new ConflictError(
						`Ref (${validRefName}) already exists in repo (${repoId})`
					);
				}

				const baseRefName = sourceRefName ?? repo.headRef;
				const baseRef = await this.refs.get(repoId, baseRefName, tx);
				if (baseRef === null) {
					throw new NotFoundError(
						`Source ref (${baseRefName}) not found in repo (${repoId})`
					);
				}
				if (baseRef.commitId === null) {
					throw new ConflictError(
						`Cannot create new ref (${validRefName}) in repo (${repoId}) from source ref (${baseRefName}) with no commit history`
					);
				}

				return this.refs.create(
					{ repoId, name: validRefName, commitId: baseRef.commitId },
					tx
				);
			}
		);
	}

	/** Rewinds or updates a ref's `commitId` to an ancestor of its current head commit. */
	async setHeadCommit(
		repoId: RepoId,
		refName: RefName,
		commitId: CommitId,
		transaction?: Transaction<'readwrite'>
	): Promise<Ref> {
		return withTransaction(
			this.db,
			[DbStore.Refs, DbStore.Commits],
			'readwrite',
			transaction ?? null,
			async (tx) => {
				const commit = await this.commits.get(commitId, tx);
				if (commit === null) {
					throw new NotFoundError(`Commit (${commitId}) not found`);
				}

				const ref = await this.refs.get(repoId, refName, tx);
				if (ref === null) {
					throw new NotFoundError(`Ref (${refName}) not found in repo (${repoId})`);
				}

				const headCommitId = ref.commitId;
				if (headCommitId === null) {
					throw new ConflictError(
						`Cannot change head commit for ref (${refName}) in repo (${repoId}) with no commit history`
					);
				}
				if (commitId === headCommitId) return ref;

				const isAncestor = await this.isAncestor(headCommitId, commitId, tx);
				if (!isAncestor) {
					throw new ConflictError(
						`Commit (${commitId}) is not an ancestor of the current head commit (${headCommitId}) for ref (${refName})`
					);
				}

				return this.refs.update(repoId, refName, commitId, tx);

				// TODO: Queue previous ref head commitId for garbage collection
			}
		);
	}

	/** Fast-forwards `targetRefName` to the head commit of `sourceRefName`. */
	async mergeRef(
		repoId: RepoId,
		sourceRefName: RefName,
		targetRefName: RefName,
		transaction?: Transaction<'readwrite'>
	): Promise<Ref> {
		return withTransaction(
			this.db,
			[DbStore.Repos, DbStore.Refs, DbStore.Commits],
			'readwrite',
			transaction ?? null,
			async (tx) => {
				const repo = await this.repos.get(repoId, tx);
				if (repo === null) {
					throw new NotFoundError(`Repo (${repoId}) not found`);
				}

				if (sourceRefName === targetRefName) {
					throw new ConflictError(`Cannot merge ref (${sourceRefName}) into itself`);
				}

				const sourceRef = await this.refs.get(repoId, sourceRefName, tx);
				if (sourceRef === null) {
					throw new NotFoundError(
						`Source ref (${sourceRefName}) not found in repo (${repoId})`
					);
				}
				if (sourceRef.commitId === null) {
					throw new ConflictError(
						`Cannot merge from source ref (${sourceRefName}) in repo (${repoId}) with no commit history`
					);
				}

				const targetRef = await this.refs.get(repoId, targetRefName, tx);
				if (targetRef === null) {
					throw new NotFoundError(
						`Target ref (${targetRefName}) not found in repo (${repoId})`
					);
				}
				if (targetRef.commitId === null) {
					throw new ConflictError(
						`Cannot merge into target ref (${targetRefName}) in repo (${repoId}) with no commit history`
					);
				}

				if (targetRef.commitId === sourceRef.commitId) {
					return targetRef;
				}

				const isAncestor = await this.isAncestor(
					sourceRef.commitId,
					targetRef.commitId,
					tx
				);
				if (!isAncestor) {
					throw new ConflictError(
						`Cannot merge source ref (${sourceRefName}) in repo (${repoId}) into target ref (${targetRefName}) because target commit (${targetRef.commitId}) is not an ancestor of source commit (${sourceRef.commitId})`
					);
				}

				return this.refs.update(repoId, targetRefName, sourceRef.commitId, tx);
			}
		);
	}

	/** Squashes commits from `sourceRefName` ahead of `targetRefName` into a single new commit on `targetRefName` and deletes `sourceRefName`. */
	async squashRef(repoId: RepoId, sourceRefName: RefName, targetRefName: RefName): Promise<Ref> {
		if (sourceRefName === targetRefName) {
			throw new ConflictError(`Cannot squash ref (${sourceRefName}) into itself`);
		}

		const { sourceCommit, targetCommitId } = await withTransaction(
			this.db,
			[DbStore.Repos, DbStore.Refs, DbStore.Commits],
			'readonly',
			null,
			async (tx) => {
				const repo = await this.repos.get(repoId, tx);
				if (repo === null) {
					throw new NotFoundError(`Repo (${repoId}) not found`);
				}
				if (repo.headRef === sourceRefName) {
					throw new ConflictError(
						`Cannot squash source ref (${sourceRefName}) in repo (${repoId}) because it is the active head ref`
					);
				}

				const sourceRef = await this.refs.get(repoId, sourceRefName, tx);
				if (sourceRef === null) {
					throw new NotFoundError(
						`Source ref (${sourceRefName}) not found in repo (${repoId})`
					);
				}
				if (sourceRef.commitId === null) {
					throw new ConflictError(
						`Cannot squash from source ref (${sourceRefName}) in repo (${repoId}) with no commit history`
					);
				}

				const targetRef = await this.refs.get(repoId, targetRefName, tx);
				if (targetRef === null) {
					throw new NotFoundError(
						`Target ref (${targetRefName}) not found in repo (${repoId})`
					);
				}
				if (targetRef.commitId === null) {
					throw new ConflictError(
						`Cannot squash into target ref (${targetRefName}) in repo (${repoId}) with no commit history`
					);
				}

				if (targetRef.commitId === sourceRef.commitId) {
					throw new ConflictError(
						`Cannot squash source ref (${sourceRefName}) in repo (${repoId}) into target ref (${targetRefName}) because they point to the same commit (${targetRef.commitId})`
					);
				}

				const isAncestor = await this.isAncestor(
					sourceRef.commitId,
					targetRef.commitId,
					tx
				);
				if (!isAncestor) {
					throw new ConflictError(
						`Cannot squash source ref (${sourceRefName}) in repo (${repoId}) into target ref (${targetRefName}) because target commit (${targetRef.commitId}) is not an ancestor of source commit (${sourceRef.commitId})`
					);
				}

				const sourceCommit = await this.commits.get(sourceRef.commitId, tx);
				if (sourceCommit === null) {
					throw new NotFoundError(
						`Source commit (${sourceRef.commitId}) not found in repo (${repoId})`
					);
				}

				return { sourceCommit, targetCommitId: targetRef.commitId };
			}
		);

		const preparedCommit = await prepareCommit({
			parentId: targetCommitId,
			treeId: sourceCommit.treeId,
			message: sourceCommit.message,
			createdAt: nowTimestamp()
		});

		return withTransaction(
			this.db,
			[DbStore.Repos, DbStore.Refs, DbStore.Commits],
			'readwrite',
			null,
			async (tx) => {
				const currentRepo = await this.repos.get(repoId, tx);
				if (currentRepo === null) {
					throw new NotFoundError(`Repo (${repoId}) not found`);
				}
				if (currentRepo.headRef === sourceRefName) {
					throw new ConflictError(
						`Cannot squash source ref (${sourceRefName}) in repo (${repoId}) because it became the active head ref concurrently`
					);
				}

				const currentSourceRef = await this.refs.get(repoId, sourceRefName, tx);
				const currentTargetRef = await this.refs.get(repoId, targetRefName, tx);
				if (
					currentSourceRef?.commitId !== sourceCommit.id ||
					currentTargetRef?.commitId !== targetCommitId
				) {
					throw new ConflictError(
						`Refs changed concurrently while squashing (${sourceRefName}) into (${targetRefName}) in repo (${repoId})`
					);
				}

				const createdCommit = await this.commits.create(preparedCommit.commit, tx);
				const updatedRef = await this.refs.update(
					repoId,
					targetRefName,
					createdCommit.id,
					tx
				);

				await this.refs.delete(repoId, sourceRefName, tx);

				// TODO: Queue previous target ref head commitId for garbage collection

				return updatedRef;
			}
		);
	}

	/** Deletes a non-active branch ref from a repository. */
	async deleteRef(
		repoId: RepoId,
		refName: RefName,
		transaction?: Transaction<'readwrite'>
	): Promise<void> {
		return withTransaction(
			this.db,
			[DbStore.Refs, DbStore.Repos],
			'readwrite',
			transaction ?? null,
			async (tx) => {
				const repo = await this.repos.get(repoId, tx);
				if (repo === null) {
					throw new NotFoundError(`Repo (${repoId}) not found`);
				}

				const ref = await this.refs.get(repoId, refName, tx);
				if (ref === null) {
					throw new NotFoundError(`Ref (${refName}) not found in repo (${repoId})`);
				}

				if (repo.headRef === refName) {
					throw new ConflictError(
						`Cannot delete active head ref (${refName}) in repo (${repoId})`
					);
				}

				await this.refs.delete(repoId, refName, tx);

				// TODO: Queue ref HEAD commitId for garbage collection
			}
		);
	}

	/** Returns whether `targetCommitId` is reachable in `headCommitId`'s ancestor chain. */
	private async isAncestor(
		headCommitId: CommitId,
		targetCommitId: CommitId,
		tx: Transaction
	): Promise<boolean> {
		let cursor: CommitId | null = headCommitId;
		while (cursor !== null) {
			const ancestors = await this.commits.getAncestors(cursor, MAX_ANCESTOR_LIMIT, tx);
			if (ancestors.some((commit) => commit.id === targetCommitId)) {
				return true;
			}
			cursor = ancestors[ancestors.length - 1]?.parentId ?? null;
		}

		return false;
	}
}
