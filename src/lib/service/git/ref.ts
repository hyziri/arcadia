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
import { RefNameSchema, type CommitId, type Ref, type RefName, type RepoId } from '#lib/model';

/** Coordinates branch ref creation, head-commit rewinding, and deletion. */
export class RefService {
	constructor(
		private readonly db: Database,
		private readonly repos: RepoRepository,
		private readonly refs: RefRepository,
		private readonly commits: CommitRepository
	) {}

	/** Creates a new branch ref pointing to `null` in an existing repository. */
	async createRef(
		id: RepoId,
		refName: string,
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
				const repo = await this.repos.get(id, tx);
				if (!repo) {
					throw new NotFoundError(`Repo (${id}) not found`);
				}

				const ref = await this.refs.get(id, validRefName, tx);
				if (ref !== null) {
					throw new ConflictError(`Ref (${validRefName}) already exists in repo (${id})`);
				}

				return this.refs.create({ repoId: id, name: validRefName, commitId: null }, tx);
			}
		);
	}

	/** Rewinds or updates a ref's `commitId` to an ancestor of its current head commit. */
	async setHeadCommit(
		id: RepoId,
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
				if (!commit) {
					throw new NotFoundError(`Commit (${commitId}) not found`);
				}

				const ref = await this.refs.get(id, refName, tx);
				if (!ref) {
					throw new NotFoundError(`Ref (${refName}) not found in repo (${id})`);
				}

				const headCommitId = ref.commitId;
				if (headCommitId === null) {
					throw new ConflictError(
						`Cannot change head commit for ref (${refName}) in repo (${id}) with no commit history`
					);
				}
				if (commitId === headCommitId) return ref;

				const ancestor = await this.isAncestor(headCommitId, commitId, tx);
				if (!ancestor) {
					throw new ValidationError(
						`Commit (${commitId}) is not an ancestor of the current head commit (${headCommitId}) for ref (${refName})`
					);
				}

				return this.refs.update(id, refName, commitId, tx);

				// TODO: Queue previous ref head commitId for garbage collection
			}
		);
	}

	/** Deletes a non-active branch ref from a repository. */
	async deleteRef(
		id: RepoId,
		refName: RefName,
		transaction?: Transaction<'readwrite'>
	): Promise<void> {
		return withTransaction(
			this.db,
			[DbStore.Refs, DbStore.Repos],
			'readwrite',
			transaction ?? null,
			async (tx) => {
				const repo = await this.repos.get(id, tx);
				if (!repo) {
					throw new NotFoundError(`Repo (${id}) not found`);
				}

				const ref = await this.refs.get(id, refName, tx);
				if (!ref) {
					throw new NotFoundError(`Ref (${refName}) not found in repo (${id})`);
				}

				if (repo.headRef === refName) {
					throw new ConflictError(
						`Cannot delete active head ref (${refName}) in repo (${id})`
					);
				}

				await this.refs.delete(id, refName, tx);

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
