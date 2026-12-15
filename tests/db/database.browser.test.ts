import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const mockEnv = vi.hoisted(() => ({ browser: true }));

vi.mock('$app/env', () => mockEnv);

import { DatabaseError } from '#lib/error';
import { getDatabase, type Database } from '#lib/db';

import { deleteTestDb } from '../common';

const DB_NAME = 'arcadia';
let openedDb: Database | undefined;

describe('getDatabase', () => {
	beforeAll(() => {
		// Silences console output during tests.
		vi.spyOn(console, 'info').mockImplementation(() => {});
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.spyOn(console, 'error').mockImplementation(() => {});
	});

	afterAll(async () => {
		vi.restoreAllMocks();
		openedDb?.close();
		await deleteTestDb(DB_NAME);
	});

	it('opens the shared database and applies migrations', async () => {
		openedDb = await getDatabase();

		expect(openedDb.name).toBe(DB_NAME);
		expect(openedDb.version).toBeGreaterThanOrEqual(1);
		expect(openedDb.objectStoreNames.length).toBeGreaterThan(0);
	});

	it('returns the same shared connection instance across calls', async () => {
		const [first, second] = await Promise.all([getDatabase(), getDatabase()]);
		openedDb = first;

		expect(first).toBe(second);
	});

	it('resets the cached connection when a version upgrade blocks', async () => {
		const initial = await getDatabase();

		// Trigger `blocking` by requesting a higher version from a second connection.
		const upgradeRequest = indexedDB.open(DB_NAME, initial.version + 1);
		await new Promise<void>((resolve, reject) => {
			upgradeRequest.onupgradeneeded = () => {
				// No-op upgrade; closes immediately after opening.
			};
			upgradeRequest.onsuccess = () => {
				upgradeRequest.result.close();
				resolve();
			};
			upgradeRequest.onerror = () => {
				reject(upgradeRequest.error ?? new Error('Failed to open v2 test connection'));
			};
		});

		// Cached promise was cleared on `blocking`, so subsequent call re-opens (and fails
		// with DatabaseError because v2 > requested v1).
		await expect(getDatabase()).rejects.toThrow(DatabaseError);
		expect(initial).toBeDefined();
	});
});
