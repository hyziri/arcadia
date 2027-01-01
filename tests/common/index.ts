/**
 * Shared test fixtures and helpers for Vitest unit and browser tests.
 *
 * Re-exports isolated IndexedDB setup and teardown utilities, deterministic
 * identifier builders, and domain fixture factories for git storage and
 * toast state tests.
 */

export { createTestDb, deleteTestDb } from './db';
export type { TestDb } from './db';

export {
	createTestSqliteDb,
	deleteOpfsSqliteStorage,
	makeCommitRow,
	makeGitBlobRow,
	makeGitObjectRow,
	makeMockSqliteDriver,
	makeMockSqliteExecutor,
	makeRefRow,
	makeRepoRow,
	makeTreeEntryRow,
	makeTreeRow,
	seedSqliteRepoAndRef
} from './db-sqlite';
export type {
	CreateTestSqliteDbOptions,
	MockSqliteDriver,
	MockSqliteExecutor,
	TestSqliteDb
} from './db-sqlite';

export {
	DEFAULT_REPO_ID,
	DEFAULT_REF_NAME,
	DEFAULT_COMMIT_ID,
	DEFAULT_OBJECT_ID,
	DEFAULT_BLOB_ID,
	DEFAULT_TIMESTAMP,
	makeRepoId,
	makeRefName,
	makeCommitId,
	makeObjectId,
	makeBlobId,
	makeTimestamp,
	makeRepo,
	makeRef,
	makeCommitInput,
	makeCommit,
	makeTreeObjectInput,
	makeTreeObject,
	makeJsonObjectInput,
	makeJsonObject,
	makeObject,
	makeBlobInput,
	makeBlob,
	seedRepoAndRef
} from './git';

export { DEFAULT_TOAST_ID, makeToastInput, makeToast } from './toast';
