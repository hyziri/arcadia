/**
 * Internal repository lifecycle service for {@link GitService}.
 */

import * as v from 'valibot';

import { MAX_REF_LIMIT, type RefRepository, type RepoRepository } from '#lib/data';
import { DbStore, withTransaction, type Database, type Transaction } from '#lib/db';
import { NotFoundError } from '#lib/error';
import {
	nowTimestamp,
	RefNameSchema,
	RepoIdSchema,
	type AfterCursor,
	type Ref,
	type RefName,
	type Repo,
	type RepoId
} from '#lib/model';

const DEFAULT_REF_NAME = v.parse(RefNameSchema, 'main');

/** Coordinates repository creation, forking, head-ref switching, and deletion. */
export class RepoService {
	constructor(
		private readonly db: Database,
		private readonly repos: RepoRepository,
		private readonly refs: RefRepository
	) {}

	/** Creates a new repository with a default `"main"` ref pointing to `null`. */
	async createRepo(transaction?: Transaction<'readwrite'>): Promise<[Repo, Ref]> {
		return withTransaction(
			this.db,
			[DbStore.Refs, DbStore.Repos],
			'readwrite',
			transaction ?? null,
			async (tx) => {
				const now = nowTimestamp();
				const repo = await this.repos.create(
					{
						id: v.parse(RepoIdSchema, crypto.randomUUID()),
						headRef: DEFAULT_REF_NAME,
						createdAt: now,
						updatedAt: now
					},
					tx
				);
				const ref = await this.refs.create(
					{ repoId: repo.id, name: DEFAULT_REF_NAME, commitId: null },
					tx
				);
				return [repo, ref];
			}
		);
	}

	/** Forks an existing repository by copying its refs to a new repository. */
	async forkRepo(repoId: RepoId, transaction?: Transaction<'readwrite'>): Promise<Repo> {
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

				const now = nowTimestamp();
				const newRepo = await this.repos.create(
					{
						id: v.parse(RepoIdSchema, crypto.randomUUID()),
						headRef: repo.headRef,
						createdAt: now,
						updatedAt: now
					},
					tx
				);

				let afterCursor: AfterCursor<RefName> | null | undefined = undefined;
				while (afterCursor !== null) {
					const refPage = await this.refs.getPaginated(
						repoId,
						afterCursor,
						MAX_REF_LIMIT,
						tx
					);
					await Promise.all(
						refPage.entries.map((ref) =>
							this.refs.create(
								{ repoId: newRepo.id, name: ref.name, commitId: ref.commitId },
								tx
							)
						)
					);
					afterCursor = refPage.afterCursor;
				}

				return newRepo;
			}
		);
	}

	/** Updates a repository's active `headRef` to point to an existing ref. */
	async setHeadRef(
		repoId: RepoId,
		refName: RefName,
		transaction?: Transaction<'readwrite'>
	): Promise<Repo> {
		return withTransaction(
			this.db,
			[DbStore.Refs, DbStore.Repos],
			'readwrite',
			transaction ?? null,
			async (tx) => {
				const ref = await this.refs.get(repoId, refName, tx);
				if (ref === null) {
					throw new NotFoundError(`Ref (${refName}) not found in repo (${repoId})`);
				}

				return await this.repos.update(
					repoId,
					{ headRef: refName, updatedAt: nowTimestamp() },
					tx
				);
			}
		);
	}

	/** Deletes a repository and all of its associated refs. */
	async deleteRepo(repoId: RepoId, transaction?: Transaction<'readwrite'>): Promise<void> {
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

				let afterCursor: AfterCursor<RefName> | null | undefined = undefined;
				while (afterCursor !== null) {
					const refPage = await this.refs.getPaginated(
						repoId,
						afterCursor,
						MAX_REF_LIMIT,
						tx
					);
					await Promise.all(
						refPage.entries.map((ref) => this.refs.delete(repoId, ref.name, tx))
					);

					// TODO: Build a Set of HEAD commit IDs to flag for garbage collection

					afterCursor = refPage.afterCursor;
				}
				await this.repos.delete(repoId, tx);
			}
		);

		// TODO: Trigger garbage collection for any HEAD commit IDs that were flagged during ref deletion
	}
}
