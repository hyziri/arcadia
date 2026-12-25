/**
 * Application error hierarchy and user-facing formatting helpers.
 *
 * Typed errors propagated to UI and route boundaries for consistent handling
 * without leaking raw transport or validation exceptions.
 */

import type { BaseIssue } from 'valibot';

/** Redacted summary of a Valibot validation issue without raw input values. */
export interface ValidationIssueSummary {
	path: string;
	kind: string;
	type: string;
	expected: string | null;
	received: string;
	message: string;
}

/** Base class for typed application errors propagated to UI and route boundaries. */
export class AppError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = new.target.name;
	}
}

/** Storage or IndexedDB transaction failure. */
export class DatabaseError extends AppError {}

/** Corrupt record found when attempting to read from database. */
export class CorruptRecordError extends DatabaseError {}

/** Transaction does not match the required mode or stores. */
export class TransactionError extends DatabaseError {}

/** Input or boundary schema validation failure. */
export class ValidationError extends AppError {}

/** Requested domain record or resource does not exist. */
export class NotFoundError extends AppError {}

/** Operation conflicts with the current state of a domain resource. */
export class ConflictError extends AppError {}

/** Web Crypto API unavailability or cryptographic operation failure. */
export class CryptoError extends AppError {}

/**
 * Redacts raw input values from Valibot issues for safe error causes and logging.
 *
 * Maps each issue to its dot-delimited path, expectation metadata, and message
 * while omitting `issue.input` and parent path values.
 *
 * @param issues - Valibot validation issues from a failed `safeParse` result.
 * @returns Redacted issue summaries suitable for attaching to an error `cause`.
 */
export function summarizeIssues(issues: readonly BaseIssue<unknown>[]): ValidationIssueSummary[] {
	return issues.map((issue) => ({
		path: issue.path?.map((segment) => String(segment.key)).join('.') ?? '',
		kind: issue.kind,
		type: issue.type,
		expected: issue.expected,
		received: issue.received,
		message: issue.message
	}));
}

/**
 * Formats a user-facing error message combining an action summary with a safe failure reason.
 *
 * @param err - Caught error value to inspect.
 * @param action - Short description of the failed operation (e.g. `'Failed to load chats'`).
 * @returns User-facing message including a known reason suffix when available.
 */
export function describeError(err: unknown, action: string): string {
	const reason = errorReason(err);
	return reason ? `${action}: ${reason}` : action;
}

/** Maps known application errors to a short, user-safe failure reason. */
function errorReason(err: unknown): string | undefined {
	if (err instanceof CorruptRecordError) return 'stored data is corrupt';
	if (err instanceof DatabaseError) return 'local storage unavailable';
	if (err instanceof ValidationError) return 'the data is invalid';
	if (err instanceof NotFoundError) return 'the requested item was not found';
	if (err instanceof ConflictError) return 'the operation conflicted with current state';
	if (err instanceof CryptoError) return 'cryptographic operation failed';
	return undefined;
}
