/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />

/**
 * Dedicated Web Worker entrypoint hosting {@link SqliteWorkerEngine}.
 *
 * Receives typed RPC requests over `self.onmessage`, executes them synchronously
 * against `sqlite-wasm`, and posts back structured responses.
 */

import type { WorkerRequest, WorkerResponse } from './protocol';
import { SqliteWorkerEngine } from './sqlite-worker';

/** Typed reference to the current dedicated worker global scope. */
const worker = self as unknown as DedicatedWorkerGlobalScope;

/** Singleton SQLite engine instance owned by this worker. */
const engine = new SqliteWorkerEngine();

/** Serializes incoming RPC messages so concurrent calls cannot interleave with `open`. */
let messageQueue: Promise<void> = Promise.resolve();

worker.onmessage = (event: MessageEvent<WorkerRequest>): void => {
	const request = event.data;
	messageQueue = messageQueue.then(() => handleRequest(request));
};

/** Executes a single RPC request and posts its correlated response. */
async function handleRequest(request: WorkerRequest): Promise<void> {
	try {
		const result = await dispatch(request);
		const response: WorkerResponse = { id: request.id, ok: true, result };
		worker.postMessage(response);
	} catch (error) {
		const response: WorkerResponse = {
			id: request.id,
			ok: false,
			message: error instanceof Error ? error.message : String(error),
			name: error instanceof Error ? error.name : undefined
		};
		worker.postMessage(response);
	}
}

/** Routes an incoming RPC request to the underlying SQLite engine. */
async function dispatch(request: WorkerRequest): Promise<unknown> {
	switch (request.type) {
		case 'open':
			await engine.open(request.dbName);
			return undefined;
		case 'execute':
			return engine.execute(request.sql, request.params);
		case 'executeMany':
			return engine.executeMany(request.sql, request.paramSets);
		case 'select':
			return engine.select(request.sql, request.params);
		case 'close':
			engine.close();
			return undefined;
	}
}
