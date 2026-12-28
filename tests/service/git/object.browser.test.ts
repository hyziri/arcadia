import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DbStore, withTransaction, type Database } from '#lib/db';
import { GitService } from '#lib/service';

import {
	createTestDb,
	DEFAULT_OBJECT_ID,
	makeJsonObject,
	makeObjectId,
	makeTreeObject,
	type TestDb
} from '../../common';

let testDb: TestDb;
let db: Database;
let git: GitService;

describe('GitService (object)', () => {
	beforeEach(async () => {
		testDb = await createTestDb('git-service-object');
		db = testDb.db;
		git = new GitService(db);
	});

	afterEach(async () => {
		await testDb.cleanup();
	});

	describe('getObject', () => {
		it('returns the tree or json object when it exists', async () => {
			const existing = makeTreeObject();
			await db.add(DbStore.Objects, existing);

			await expect(git.getObject(existing.id)).resolves.toEqual(existing);
		});

		it('returns null when the object does not exist', async () => {
			await expect(git.getObject(DEFAULT_OBJECT_ID)).resolves.toBeNull();
		});

		it('reads uncommitted writes within a caller-supplied transaction', async () => {
			const object = makeJsonObject();

			await expect(
				withTransaction(db, DbStore.Objects, 'readwrite', null, async (tx) => {
					await tx.objectStore(DbStore.Objects).add(object);
					return git.getObject(object.id, tx);
				})
			).resolves.toEqual(object);
		});
	});

	describe('getManyObjects', () => {
		it('returns a map of found objects keyed by id', async () => {
			const first = makeTreeObject({ id: makeObjectId(1) });
			const second = makeJsonObject({ id: makeObjectId(2) });
			const missingId = makeObjectId(3);
			await Promise.all([first, second].map((o) => db.add(DbStore.Objects, o)));

			await expect(git.getManyObjects([first.id, second.id, missingId])).resolves.toEqual(
				new Map([
					[first.id, first],
					[second.id, second]
				])
			);
		});

		it('reads uncommitted writes within a caller-supplied transaction', async () => {
			const object = makeJsonObject();

			await expect(
				withTransaction(db, DbStore.Objects, 'readwrite', null, async (tx) => {
					await tx.objectStore(DbStore.Objects).add(object);
					return git.getManyObjects([object.id], tx);
				})
			).resolves.toEqual(new Map([[object.id, object]]));
		});
	});
});
