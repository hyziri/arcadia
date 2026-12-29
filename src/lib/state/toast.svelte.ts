/**
 * Reactive state, timer management, and context for layout-owned toasts.
 *
 * Provides {@link createToastState} for managing active toast notifications and
 * their auto-dismiss timers, plus typed context accessors for descendants.
 *
 * @example
 * Setting up toast state and context in the root layout (`+layout.svelte`):
 * ```svelte
 * <script lang="ts">
 * 	import { onDestroy } from 'svelte';
 *
 * 	import { createToastState, setToastContext } from '#lib/state';
 * 	import { Toast } from '#lib/ui';
 *
 * 	let { children } = $props();
 *
 * 	const toastState = createToastState();
 * 	setToastContext(toastState.controller);
 *
 * 	onDestroy(() => toastState.clear());
 * </script>
 *
 * {@render children()}
 * <Toast
 * 	toasts={toastState.toasts}
 * 	dismissToast={toastState.controller.dismissToast}
 * 	pauseToast={toastState.pauseToast}
 * 	resumeToast={toastState.resumeToast}
 * />
 * ```
 *
 * Utilizing the toast context in a descendant component or page:
 * ```svelte
 * <script lang="ts">
 * 	import { describeError } from '#lib/error';
 * 	import { getToastContext } from '#lib/state';
 *
 * 	const { showToast } = getToastContext();
 *
 * 	async function handleSave() {
 * 		try {
 * 			// ...perform action
 * 			showToast({ kind: 'success', message: 'Saved changes' });
 * 		} catch (error: unknown) {
 * 			showToast({
 * 				kind: 'error',
 * 				message: describeError(error, 'Failed to save changes'),
 * 				duration: 0
 * 			});
 * 		}
 * 	}
 * </script>
 * ```
 */

import { createContext } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';

/** Default auto-dismiss delay in milliseconds when `duration` is omitted. */
const DEFAULT_TOAST_DURATION_MS = 4000;

/** Visual category used to select toast styling and accessibility roles. */
export type ToastKind = 'success' | 'error' | 'info' | 'warning';

/** Notification data held by the layout while a toast is active. */
export interface Toast {
	id: string;
	kind: ToastKind;
	message: string;
	duration?: number;
}

/** Commands exposed to descendants by the layout that owns toast state. */
export interface ToastController {
	showToast: (toast: Omit<Toast, 'id'>) => void;
	dismissToast: (toastId: string) => void;
}

/** Reactive toast list and lifecycle controls owned by the root layout. */
export interface ToastState {
	readonly toasts: Toast[];
	readonly controller: ToastController;
	pauseToast: (toastId: string) => void;
	resumeToast: (toastId: string) => void;
	clear: () => void;
}

interface ToastTimer {
	timeoutId: ReturnType<typeof globalThis.setTimeout>;
	startedAt: number;
	remaining: number;
	paused: boolean;
}

/** Typed getter and setter for the layout-scoped toast controller. */
export const [getToastContext, setToastContext] = createContext<ToastController>();

/**
 * Creates a reactive toast state container with auto-dismiss and pause/resume timers.
 *
 * @returns A {@link ToastState} exposing the active toast list, controller, and timer controls.
 */
export function createToastState(): ToastState {
	const toastTimers = new SvelteMap<string, ToastTimer>();
	let toasts = $state<Toast[]>([]);

	const dismissToast = (toastId: string): void => {
		const timer = toastTimers.get(toastId);
		if (timer) globalThis.clearTimeout(timer.timeoutId);
		toastTimers.delete(toastId);
		toasts = toasts.filter((t) => t.id !== toastId);
	};

	const showToast = (toast: Omit<Toast, 'id'>): void => {
		const id = crypto.randomUUID();
		const duration = toast.duration ?? DEFAULT_TOAST_DURATION_MS;

		toasts.push({ ...toast, id });

		if (duration > 0) {
			toastTimers.set(id, {
				timeoutId: globalThis.setTimeout(() => dismissToast(id), duration),
				startedAt: Date.now(),
				remaining: duration,
				paused: false
			});
		}
	};

	const pauseToast = (toastId: string): void => {
		const timer = toastTimers.get(toastId);
		if (!timer || timer.paused) return;

		globalThis.clearTimeout(timer.timeoutId);
		timer.remaining = Math.max(0, timer.remaining - (Date.now() - timer.startedAt));
		timer.paused = true;
	};

	const resumeToast = (toastId: string): void => {
		const timer = toastTimers.get(toastId);
		if (!timer || !timer.paused) return;

		timer.startedAt = Date.now();
		timer.timeoutId = globalThis.setTimeout(() => dismissToast(toastId), timer.remaining);
		timer.paused = false;
	};

	const clear = (): void => {
		for (const timer of toastTimers.values()) {
			globalThis.clearTimeout(timer.timeoutId);
		}
		toastTimers.clear();
		toasts = [];
	};

	const controller: ToastController = { showToast, dismissToast };

	return {
		get toasts() {
			return toasts;
		},
		controller,
		pauseToast,
		resumeToast,
		clear
	};
}
