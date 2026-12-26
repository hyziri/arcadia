/**
 * Internal repository lifecycle service for {@link GitService}.
 */

import * as v from 'valibot';

import { MAX_REF_LIMIT, type RefRepository, type RepoRepository } from '#lib/data';
import { DbStore, withTransaction, type Database, type Transaction } from '#lib/db';
import { NotFoundError } from '#lib/error';
import {
	generateUuidV7,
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
				const now = Date.now();
				const repo = await this.repos.create(
					{
						id: v.parse(RepoIdSchema, generateUuidV7(now)),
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
	async forkRepo(id: RepoId, transaction?: Transaction<'readwrite'>): Promise<Repo> {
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

				const now = Date.now();
				const newRepo = await this.repos.create(
					{
						id: v.parse(RepoIdSchema, generateUuidV7(now)),
						headRef: repo.headRef,
						createdAt: now,
						updatedAt: now
					},
					tx
				);

				let afterCursor: AfterCursor<RefName> | null | undefined = undefined;
				while (afterCursor !== null) {
					const refPage = await this.refs.getPaginated(
						id,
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
		id: RepoId,
		refName: RefName,
		transaction?: Transaction<'readwrite'>
	): Promise<Repo> {
		return withTransaction(
			this.db,
			[DbStore.Refs, DbStore.Repos],
			'readwrite',
			transaction ?? null,
			async (tx) => {
				const ref = await this.refs.get(id, refName, tx);
				if (!ref) {
					throw new NotFoundError(`Ref (${refName}) not found in repo (${id})`);
				}

				return await this.repos.update(id, { headRef: refName, updatedAt: Date.now() }, tx);
			}
		);
	}

	/** Deletes a repository and all of its associated refs. */
	async deleteRepo(id: RepoId, transaction?: Transaction<'readwrite'>): Promise<void> {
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

				let afterCursor: AfterCursor<RefName> | null | undefined = undefined;
				while (afterCursor !== null) {
					const refPage = await this.refs.getPaginated(
						id,
						afterCursor,
						MAX_REF_LIMIT,
						tx
					);
					await Promise.all(
						refPage.entries.map((ref) => this.refs.delete(id, ref.name, tx))
					);

					// TODO: Build a Set of HEAD commit IDs to flag for garbage collection

					afterCursor = refPage.afterCursor;
				}
				await this.repos.delete(id, tx);
			}
		);

		// TODO: Trigger garbage collection for any HEAD commit IDs that were flagged during ref deletion
	}
}
