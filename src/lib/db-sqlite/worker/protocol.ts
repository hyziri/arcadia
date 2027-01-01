/**
 * Typed RPC message contracts between the browser SQLite adapter and its dedicated worker.
 */

import type { SqlValue } from '../driver';

/** Request payload sent from the main thread to the dedicated SQLite worker (without correlation ID). */
export type WorkerRequestPayload =
	| { type: 'open'; dbName: string }
	| { type: 'execute'; sql: string; params?: readonly SqlValue[] }
	| { type: 'executeMany'; sql: string; paramSets: readonly (readonly SqlValue[])[] }
	| { type: 'select'; sql: string; params?: readonly SqlValue[] }
	| { type: 'close' };

/** Correlated request message sent from the main thread to the dedicated SQLite worker. */
export type WorkerRequest = WorkerRequestPayload & { id: number };

/** Response payload returned from the dedicated SQLite worker to the main thread. */
export type WorkerResponse =
	| { id: number; ok: true; result: unknown }
	| { id: number; ok: false; message: string; name?: string };
