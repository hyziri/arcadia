/**
 * Internal commit persistence and reachability validation service for {@link GitService}.
 */

import * as v from 'valibot';

import {
	CommitSchema,
	GitBlobSchema,
	GitJsonObjectSchema,
	GitTreeObjectSchema,
	type Commit,
	type GitBlob,
	type GitJsonObject,
	type GitObject,
	type GitTreeObject
} from '#lib/model';
import { CryptoError, summarizeIssues, ValidationError } from '#lib/error';

/** Distributive `Omit` preserving discriminated union variants. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** Nominal brand symbol preventing un-prepared records from satisfying {@link Prepared}. */
declare const preparedBrand: unique symbol;
/** Compile-time brand proving a record was hashed and frozen by {@link prepareCommit}. */
export type Prepared<T> = T & { readonly [preparedBrand]: true };

/** Shared UTF-8 encoder for hashing commit, object, and MIME metadata payloads. */
const textEncoder = new TextEncoder();
/** Runtime provenance set tracking frozen records produced by {@link prepareCommit}. */
const preparedRecords = new WeakSet<object>();

/**
 * Atomic commit payload containing the prepared commit and any new or modified objects and blobs.
 */
export interface CommitInput {
	/** Prepared commit record to persist. */
	readonly commit: Prepared<Commit>;
	/** New or modified tree/JSON objects referenced by `commit`. */
	readonly objects: readonly Prepared<GitObject>[];
	/** New or modified binary blobs referenced by `objects`. */
	readonly blobs: readonly Prepared<GitBlob>[];
}

/**
 * Computes SHA-256 content-addressed IDs for a commit and its new or modified objects and blobs.
 *
 * Call this outside of an IndexedDB transaction so async Web Crypto hashing does not
 * cause the transaction to auto-commit before passing the result to {@link GitService.createCommit}.
 *
 * @param commit - Commit payload without its content-addressed `id`.
 * @param objects - New or modified tree/JSON object payloads without content-addressed `id`s.
 * @param blobs - New or modified binary blob payloads without content-addressed `id`s.
 * @returns A {@link CommitInput} containing the hashed commit, objects, and blobs.
 * @throws {ValidationError} If any resulting record fails schema validation.
 * @throws {CryptoError} If the Web Crypto API is unavailable or SHA-256 hashing fails.
 */
export async function prepareCommit(
	commit: Omit<Commit, 'id'>,
	objects: DistributiveOmit<GitObject, 'id'>[] = [],
	blobs: Omit<GitBlob, 'id'>[] = []
): Promise<CommitInput> {
	let serializedCommit: string;
	try {
		serializedCommit = canonicalJson({
			parentId: commit.parentId,
			treeId: commit.treeId,
			message: commit.message,
			createdAt: commit.createdAt
		});
	} catch (error) {
		throw new ValidationError('Commit record is not JSON-serializable', { cause: error });
	}

	const digest = await sha256(serializedCommit);
	const commitResult = v.safeParse(CommitSchema, {
		id: digest,
		parentId: commit.parentId,
		treeId: commit.treeId,
		message: commit.message,
		createdAt: commit.createdAt
	});
	if (!commitResult.success) {
		throw new ValidationError('Invalid commit record', {
			cause: summarizeIssues(commitResult.issues)
		});
	}

	const [preparedObjects, preparedBlobs] = await Promise.all([
		Promise.all(objects.map(prepareObject)),
		Promise.all(blobs.map(prepareBlob))
	]);

	return Object.freeze({
		commit: markPrepared(commitResult.output),
		objects: Object.freeze(preparedObjects),
		blobs: Object.freeze(preparedBlobs)
	});
}

/** Computes the SHA-256 content-addressed ID for a tree or JSON object. */
async function prepareObject(
	object: DistributiveOmit<GitObject, 'id'>
): Promise<Prepared<GitObject>> {
	switch (object.type) {
		case 'tree':
			return prepareTreeObject(object);
		case 'json':
			return prepareJsonObject(object);
		default: {
			object satisfies never;
			const rawType = (object as { type?: unknown }).type;
			const typeLabel = typeof rawType === 'string' ? rawType : typeof rawType;
			throw new ValidationError(`Unsupported object type: ${typeLabel}`);
		}
	}
}

/** Computes the SHA-256 content-addressed ID for a tree object and freezes its entries. */
async function prepareTreeObject(
	object: Omit<GitTreeObject, 'id'>
): Promise<Prepared<GitTreeObject>> {
	let serializedData: string;
	try {
		serializedData = canonicalJson({ type: 'tree', entries: object.entries });
	} catch (error) {
		throw new ValidationError('Tree object is not JSON-serializable', { cause: error });
	}

	const digest = await sha256(serializedData);
	const result = v.safeParse(GitTreeObjectSchema, {
		type: 'tree',
		id: digest,
		entries: object.entries
	});
	if (!result.success) {
		throw new ValidationError('Invalid tree object record', {
			cause: summarizeIssues(result.issues)
		});
	}

	const validatedTree = result.output;
	for (const entry of Object.values(validatedTree.entries)) {
		Object.freeze(entry);
	}
	Object.freeze(validatedTree.entries);

	return markPrepared(validatedTree);
}

/** Computes the SHA-256 content-addressed ID for a JSON object and deep-freezes its data. */
async function prepareJsonObject(
	object: Omit<GitJsonObject, 'id'>
): Promise<Prepared<GitJsonObject>> {
	let serializedData: string;
	try {
		serializedData = canonicalJson(object.data);
	} catch (error) {
		throw new ValidationError('JSON object is not JSON-serializable', { cause: error });
	}

	const digest = await sha256(`{"type":"json","data":${serializedData}}`);
	const clonedData: unknown = JSON.parse(serializedData);
	const result = v.safeParse(GitJsonObjectSchema, {
		type: 'json',
		id: digest,
		data: clonedData
	});
	if (!result.success) {
		throw new ValidationError('Invalid JSON object record', {
			cause: summarizeIssues(result.issues)
		});
	}

	const validatedJson = result.output;
	deepFreeze(validatedJson.data);

	return markPrepared(validatedJson);
}

/** Computes the SHA-256 content-addressed ID for a binary blob. */
async function prepareBlob(blob: Omit<GitBlob, 'id'>): Promise<Prepared<GitBlob>> {
	if (!(blob.data instanceof Uint8Array)) {
		throw new ValidationError('Invalid blob data: expected Uint8Array');
	}

	// Typed arrays with elements cannot be frozen; copy to isolate from caller mutations.
	const data = new Uint8Array(blob.data);
	const mimeBytes = textEncoder.encode(`${blob.mimeType}\0`);
	const payload = new Uint8Array(mimeBytes.length + data.length);
	payload.set(mimeBytes, 0);
	payload.set(data, mimeBytes.length);

	const digest = await sha256(payload);
	const result = v.safeParse(GitBlobSchema, { id: digest, mimeType: blob.mimeType, data });
	if (!result.success) {
		throw new ValidationError('Invalid blob record', {
			cause: summarizeIssues(result.issues)
		});
	}

	return markPrepared(result.output);
}

/** Computes a lowercase hex SHA-256 digest from a UTF-8 string or binary buffer. */
async function sha256(input: BufferSource | string): Promise<string> {
	if (!globalThis.crypto?.subtle) {
		throw new CryptoError('Web Crypto API is unavailable in this context');
	}

	const bytes = typeof input === 'string' ? textEncoder.encode(input) : input;
	try {
		const digest = await crypto.subtle.digest('SHA-256', bytes);
		return Array.from(new Uint8Array(digest), (byte) =>
			byte.toString(16).padStart(2, '0')
		).join('');
	} catch (error) {
		throw new CryptoError('Failed to compute SHA-256 digest', { cause: error });
	}
}

/** Shallowly freezes `record`, registers its runtime provenance, and brands it {@link Prepared}. */
function markPrepared<T extends object>(record: T): Prepared<T> {
	Object.freeze(record);
	preparedRecords.add(record);
	return record as Prepared<T>;
}

/** Serializes a JSON-compatible value with sorted object keys for deterministic hashing. */
function canonicalJson(value: unknown, seen = new WeakSet<object>()): string {
	if (value === null || typeof value === 'boolean' || typeof value === 'string') {
		return JSON.stringify(value);
	}
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) {
			throw new TypeError('Non-finite number is not valid JSON');
		}
		return JSON.stringify(value);
	}
	if (typeof value !== 'object') {
		throw new TypeError(`Unsupported JSON value type: ${typeof value}`);
	}

	if (seen.has(value)) {
		throw new TypeError('Circular reference in JSON value');
	}
	seen.add(value);

	try {
		if (Array.isArray(value)) {
			const items = Array.from(value, (item) =>
				item === undefined ? 'null' : canonicalJson(item, seen)
			);
			return `[${items.join(',')}]`;
		}

		const proto: unknown = Object.getPrototypeOf(value);
		if (proto !== Object.prototype && proto !== null) {
			throw new TypeError('Unsupported non-plain object in JSON value');
		}

		const record = value as Record<string, unknown>;
		const pairs: string[] = [];
		for (const key of Object.keys(record).sort()) {
			const prop = record[key];
			if (prop !== undefined) {
				pairs.push(`${JSON.stringify(key)}:${canonicalJson(prop, seen)}`);
			}
		}
		return `{${pairs.join(',')}}`;
	} finally {
		seen.delete(value);
	}
}

/** Recursively freezes plain objects and arrays while skipping primitives and typed array views. */
function deepFreeze(value: unknown): void {
	if (value === null || typeof value !== 'object' || ArrayBuffer.isView(value)) {
		return;
	}
	if (Object.isFrozen(value)) {
		return;
	}
	Object.freeze(value);
	for (const prop of Object.values(value)) {
		deepFreeze(prop);
	}
}
