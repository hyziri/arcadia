/**
 * Application business logic and workflow orchestration layer.
 *
 * Coordinates domain invariants, validation, and atomic multi-store transactions
 * over the data access layer for UI state and route consumers.
 */

export { prepareBlobs, prepareCommit, prepareObjects, GitService } from './git';
export type { CommitInput, Prepared } from './git';
