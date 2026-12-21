/**
 * Toast notification fixture helpers for UI and state tests.
 *
 * Provides a default toast identifier and factory functions for constructing
 * `showToast` input payloads and {@link Toast} records with optional overrides.
 */

import type { Toast } from '#lib/state';

/** Default toast ID used across test fixtures. */
export const DEFAULT_TOAST_ID = '0';

/**
 * Creates a toast input fixture omitting `id` for `showToast` calls.
 *
 * @param overrides - Partial toast input fields to override the defaults.
 * @returns An `Omit<Toast, 'id'>` payload with defaults applied for any fields not overridden.
 */
export function makeToastInput(overrides?: Partial<Omit<Toast, 'id'>>): Omit<Toast, 'id'> {
	return {
		kind: 'success',
		message: 'Default toast message.',
		...overrides
	};
}

/**
 * Creates a {@link Toast} fixture with sensible defaults.
 *
 * @param overrides - Partial toast fields to override the defaults.
 * @returns A {@link Toast} object with defaults applied for any fields not overridden.
 */
export function makeToast(overrides?: Partial<Toast>): Toast {
	return {
		id: DEFAULT_TOAST_ID,
		...makeToastInput(overrides),
		...overrides
	};
}
