/**
 * Application error hierarchy and user-facing formatting helpers.
 *
 * Typed errors propagated to UI and route boundaries for consistent handling
 * without leaking raw transport or validation exceptions.
 */

/** Base class for typed application errors propagated to UI and route boundaries. */
export class AppError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = new.target.name;
	}
}

/** Storage or IndexedDB transaction failure. */
export class DatabaseError extends AppError {}
