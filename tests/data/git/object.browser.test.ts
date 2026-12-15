import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ObjectRepository } from '#lib/data';
import { DbStore, withTransaction, type Database } from '#lib/db';
import { AppError, DatabaseError, ValidationError } from '#lib/error';
import type { GitObject } from '#lib/model';

import {
	createTestDb,
	DEFAULT_BLOB_ID,
	DEFAULT_OBJECT_ID,
	makeBlobId,
	makeJsonObject,
	makeObject,
	makeObjectId,
	makeTreeObject,
	type TestDb
} from '../../common';

let testDb: TestDb;
let db: Database;
let objects: ObjectRepository;

describe('ObjectRepository', () => {
	beforeEach(async () => {
		testDb = await createTestDb('arcadia-object-test');
		db = testDb.db;
		objects = new ObjectRepository(db);
	});

	afterEach(async () => {
		await testDb.cleanup();
	});

	describe('create', () => {
		it('persists and returns a valid object record', async () => {
			const object = makeObject();

			await expect(objects.create(object)).resolves.toEqual(object);
			await expect(db.get(DbStore.Objects, object.id)).resolves.toEqual(object);
		});

		it.each<{ label: string; existing: GitObject; duplicate: GitObject }>([
			{
				label: 'tree',
				existing: makeTreeObject({ entries: { a: { kind: 'blob', id: DEFAULT_BLOB_ID } } }),
				duplicate: makeTreeObject({ entries: { a: { kind: 'blob', id: DEFAULT_BLOB_ID } } })
			},
			{
				label: 'json',
				existing: makeJsonObject({ data: { nested: [1, { a: true }] } }),
				duplicate: makeJsonObject({ data: { nested: [1, { a: true }] } })
			}
		])(
			'returns existing $label object without overwriting on duplicate object ID',
			async ({ existing, duplicate }) => {
				await db.add(DbStore.Objects, existing);

				await expect(objects.create(duplicate)).resolves.toEqual(existing);
				await expect(db.get(DbStore.Objects, existing.id)).resolves.toEqual(existing);
			}
		);

		it('participates in a caller-owned readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const object = makeObject();

			await expect(
				withTransaction(db, DbStore.Objects, 'readwrite', undefined, async (tx) => {
					await objects.create(object, tx);
					throw new AbortError('rollback');
				})
			).rejects.toThrow(AbortError);
			await expect(db.get(DbStore.Objects, object.id)).resolves.toBeUndefined();
		});

		it('throws ValidationError for invalid object input without writing', async () => {
			const invalid = makeObject({ type: 'invalid' as unknown as 'json' });

			await expect(objects.create(invalid)).rejects.toThrow(ValidationError);
			await expect(db.get(DbStore.Objects, invalid.id)).resolves.toBeUndefined();
		});

		it('throws DatabaseError when a duplicate exists and the stored record fails schema validation', async () => {
			const corrupt = makeObject({ type: 'invalid' as unknown as 'json' });
			const duplicate = makeObject({ id: corrupt.id });
			await db.add(DbStore.Objects, corrupt);

			const rejection = objects.create(duplicate);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/Corrupt object record/);
		});

		it.each<{ label: string; existing: GitObject; duplicate: GitObject }>([
			{
				label: 'different type',
				existing: makeTreeObject(),
				duplicate: makeJsonObject()
			},
			{
				label: 'tree with different entry count',
				existing: makeTreeObject({ entries: { a: { kind: 'blob', id: DEFAULT_BLOB_ID } } }),
				duplicate: makeTreeObject({ entries: {} })
			},
			{
				label: 'tree with different entry key',
				existing: makeTreeObject({ entries: { a: { kind: 'blob', id: DEFAULT_BLOB_ID } } }),
				duplicate: makeTreeObject({ entries: { b: { kind: 'blob', id: DEFAULT_BLOB_ID } } })
			},
			{
				label: 'tree with different entry kind',
				existing: makeTreeObject({ entries: { a: { kind: 'blob', id: DEFAULT_BLOB_ID } } }),
				duplicate: makeTreeObject({
					entries: { a: { kind: 'object', id: DEFAULT_OBJECT_ID } }
				})
			},
			{
				label: 'tree with different entry id',
				existing: makeTreeObject({ entries: { a: { kind: 'blob', id: makeBlobId(1) } } }),
				duplicate: makeTreeObject({ entries: { a: { kind: 'blob', id: makeBlobId(2) } } })
			},
			{
				label: 'json with null vs object',
				existing: makeJsonObject({ data: null }),
				duplicate: makeJsonObject({ data: { a: 1 } })
			},
			{
				label: 'json with different array length',
				existing: makeJsonObject({ data: [1, 2] }),
				duplicate: makeJsonObject({ data: [1] })
			},
			{
				label: 'json with different array element',
				existing: makeJsonObject({ data: [1, 2] }),
				duplicate: makeJsonObject({ data: [1, 3] })
			},
			{
				label: 'json with different object key count',
				existing: makeJsonObject({ data: { a: 1, b: 2 } }),
				duplicate: makeJsonObject({ data: { a: 1 } })
			},
			{
				label: 'json with different object key',
				existing: makeJsonObject({ data: { a: 1 } }),
				duplicate: makeJsonObject({ data: { b: 1 } })
			},
			{
				label: 'json with different nested value',
				existing: makeJsonObject({ data: { nested: { a: 1 } } }),
				duplicate: makeJsonObject({ data: { nested: { a: 2 } } })
			}
		])(
			'throws DatabaseError when object with same ID has $label',
			async ({ existing, duplicate }) => {
				await db.add(DbStore.Objects, existing);

				const rejection = objects.create(duplicate);

				await expect(rejection).rejects.toThrow(DatabaseError);
				await expect(rejection).rejects.toThrow(/already exists with different data/);
			}
		);

		it('throws DatabaseError when supplied a readonly transaction', async () => {
			const object = makeObject();

			const rejection = withTransaction(db, DbStore.Objects, 'readonly', undefined, (tx) =>
				objects.create(object, tx as unknown as Parameters<ObjectRepository['create']>[1])
			);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(
				/Supplied transaction must be opened in readwrite mode/
			);
			await expect(db.get(DbStore.Objects, object.id)).resolves.toBeUndefined();
		});
	});

	describe('get', () => {
		it('returns the stored object when it exists', async () => {
			const existing = makeObject();
			await db.add(DbStore.Objects, existing);

			await expect(objects.get(existing.id)).resolves.toEqual(existing);
		});

		it('returns null when the object does not exist', async () => {
			const missingId = DEFAULT_OBJECT_ID;

			await expect(objects.get(missingId)).resolves.toBeNull();
		});

		it('reads uncommitted writes within a caller-owned transaction', async () => {
			const object = makeObject();

			await expect(
				withTransaction(db, DbStore.Objects, 'readwrite', undefined, async (tx) => {
					await tx.objectStore(DbStore.Objects).add(object);
					return objects.get(object.id, tx);
				})
			).resolves.toEqual(object);
		});

		it('throws DatabaseError when the stored record fails schema validation', async () => {
			const corrupt = makeObject({ type: 'invalid' as unknown as 'json' });
			await db.add(DbStore.Objects, corrupt);

			const rejection = objects.get(corrupt.id);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/Corrupt object record/);
		});

		it('throws DatabaseError when supplied a transaction without the objects store', async () => {
			const rejection = withTransaction(db, DbStore.Repos, 'readonly', undefined, (tx) =>
				objects.get(DEFAULT_OBJECT_ID, tx)
			);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(
				/Supplied transaction does not contain required store/
			);
		});
	});

	describe('getMany', () => {
		it('returns stored objects when they exist', async () => {
			const first = makeJsonObject({ id: makeObjectId(1) });
			const second = makeTreeObject({ id: makeObjectId(2) });
			await Promise.all([first, second].map((o) => db.add(DbStore.Objects, o)));

			await expect(objects.getMany([first.id, second.id])).resolves.toEqual(
				new Map([
					[first.id, first],
					[second.id, second]
				])
			);
		});

		it('deduplicates requested IDs and omits missing objects', async () => {
			const existing = makeObject({ id: makeObjectId(1) });
			const missingId = makeObjectId(2);
			await db.add(DbStore.Objects, existing);

			await expect(objects.getMany([existing.id, existing.id, missingId])).resolves.toEqual(
				new Map([[existing.id, existing]])
			);
		});

		it('returns empty map when no ids are provided', async () => {
			const existing = makeObject();
			await db.add(DbStore.Objects, existing);

			await expect(objects.getMany([])).resolves.toEqual(new Map());
		});

		it('returns empty map when no stored objects were found', async () => {
			const existing = makeObject({ id: makeObjectId(1) });
			const missingId = makeObjectId(2);
			await db.add(DbStore.Objects, existing);

			await expect(objects.getMany([missingId])).resolves.toEqual(new Map());
		});

		it('reads uncommitted writes within a caller-owned transaction', async () => {
			const existing = makeObject({ id: makeObjectId(1) });
			const uncommitted = makeObject({ id: makeObjectId(2) });
			await db.add(DbStore.Objects, existing);

			const found = await withTransaction(
				db,
				DbStore.Objects,
				'readwrite',
				undefined,
				async (tx) => {
					await tx.objectStore(DbStore.Objects).add(uncommitted);
					return objects.getMany([existing.id, uncommitted.id], tx);
				}
			);

			expect(found).toEqual(
				new Map([
					[existing.id, existing],
					[uncommitted.id, uncommitted]
				])
			);
		});

		it('throws ValidationError when batch exceeds max batch size', async () => {
			const ids = Array.from({ length: 101 }, (_, i) => makeObjectId(i));

			await expect(objects.getMany(ids)).rejects.toThrow(ValidationError);
		});

		it('throws DatabaseError when a stored record fails schema validation', async () => {
			const corrupt = makeObject({ type: 'invalid' as unknown as 'json' });
			await db.add(DbStore.Objects, corrupt);

			const rejection = objects.getMany([corrupt.id]);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(/Corrupt object record/);
		});

		it('throws DatabaseError when supplied a transaction without the objects store', async () => {
			const rejection = withTransaction(db, DbStore.Repos, 'readonly', undefined, (tx) =>
				// getMany still validates a supplied transaction even when ids is empty
				objects.getMany([], tx)
			);

			await expect(rejection).rejects.toThrow(DatabaseError);
			await expect(rejection).rejects.toThrow(
				/Supplied transaction does not contain required store/
			);
		});
	});

	describe('delete', () => {
		it('removes an existing object record', async () => {
			const existing = makeObject();
			await db.add(DbStore.Objects, existing);

			await objects.delete(existing.id);

			await expect(db.get(DbStore.Objects, existing.id)).resolves.toBeUndefined();
		});

		it('succeeds idempotently when the object does not exist', async () => {
			const missingId = DEFAULT_OBJECT_ID;

			await expect(objects.delete(missingId)).resolves.toBeUndefined();
		});

		it('participates in a caller-owned readwrite transaction and rolls back on abort', async () => {
			class AbortError extends AppError {}
			const existing = makeObject();
			await db.add(DbStore.Objects, existing);

			await expect(
				withTransaction(db, DbStore.Objects, 'readwrite', undefined, async (tx) => {
					await objects.delete(existing.id, tx);
					throw new AbortError('rollback');
				})
			).rejects.toThrow(AbortError);
			await expect(db.get(DbStore.Objects, existing.id)).resolves.toEqual(existing);
		});

		it('throws DatabaseError when supplied a readonly transaction', async () => {
			const existing = makeObject();
			await db.add(DbStore.Objects, existing);

			await expect(
				withTransaction(db, DbStore.Objects, 'readonly', undefined, (tx) =>
					objects.delete(
						existing.id,
						tx as unknown as Parameters<ObjectRepository['delete']>[1]
					)
				)
			).rejects.toThrow(DatabaseError);
			await expect(db.get(DbStore.Objects, existing.id)).resolves.toEqual(existing);
		});
	});
});
