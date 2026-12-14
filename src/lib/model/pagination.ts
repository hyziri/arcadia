/**
 * Generic keyset pagination cursors and page containers.
 *
 * Defines directional cursor types and page envelopes for paginated repository queries.
 */

/**
 * Cursor targeting entries strictly before `key` in the sort order.
 *
 * @typeParam K - Sort key type used to seek in the underlying store or index
 */
export interface BeforeCursor<K = string> {
	readonly direction: 'before';
	readonly key: K;
}

/**
 * Cursor targeting entries strictly after `key` in the sort order.
 *
 * @typeParam K - Sort key type used to seek in the underlying store or index
 */
export interface AfterCursor<K = string> {
	readonly direction: 'after';
	readonly key: K;
}

/**
 * Bidirectional keyset cursor accepted by paginated queries.
 *
 * @typeParam K - Sort key type used to seek in the underlying store or index
 */
export type KeysetCursor<K = string> = BeforeCursor<K> | AfterCursor<K>;

/**
 * Paginated slice of entries with typed cursors for adjacent pages.
 *
 * @typeParam T - Entry type returned in the page.
 * @typeParam K - Sort key type carried by {@link BeforeCursor} and {@link AfterCursor}.
 */
export interface Page<T, K = string> {
	readonly entries: T[];
	readonly beforeCursor: BeforeCursor<K> | null;
	readonly afterCursor: AfterCursor<K> | null;
}

/**
 * Creates a {@link BeforeCursor} for the given sort key.
 *
 * @typeParam K - Sort key type.
 * @param key - Exclusive upper-bound key to paginate before.
 * @returns A typed backward cursor.
 */
export function beforeCursor<K>(key: K): BeforeCursor<K> {
	return { direction: 'before', key: key };
}

/**
 * Creates an {@link AfterCursor} for the given sort key.
 *
 * @typeParam K - Sort key type.
 * @param key - Exclusive lower-bound key to paginate after.
 * @returns A typed forward cursor.
 */
export function afterCursor<K>(key: K): AfterCursor<K> {
	return { direction: 'after', key: key };
}
