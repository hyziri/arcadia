import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createToastState } from '#lib/state';

import { makeToastInput } from '../common';

describe('createToastState', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('starts with an empty toasts list', () => {
		const toastState = createToastState();
		expect(toastState.toasts).toHaveLength(0);
	});

	describe('showToast', () => {
		it('adds a toast with a generated id', () => {
			const input = makeToastInput();
			const toastState = createToastState();

			toastState.controller.showToast(input);

			expect(toastState.toasts[0]).toMatchObject(input);
			expect(typeof toastState.toasts[0].id).toBe('string');
			expect(toastState.toasts[0].id).not.toBe('');
		});

		it('auto-dismisses toast after default duration elapses', () => {
			const toastState = createToastState();

			toastState.controller.showToast(makeToastInput());
			expect(toastState.toasts).toHaveLength(1);

			vi.advanceTimersByTime(3999);
			expect(toastState.toasts).toHaveLength(1);

			vi.advanceTimersByTime(1);
			expect(toastState.toasts).toHaveLength(0);
		});

		it('auto-dismisses toast after custom duration elapses', () => {
			const toastState = createToastState();

			toastState.controller.showToast(makeToastInput({ duration: 400 }));
			expect(toastState.toasts).toHaveLength(1);

			vi.advanceTimersByTime(399);
			expect(toastState.toasts).toHaveLength(1);

			vi.advanceTimersByTime(1);
			expect(toastState.toasts).toHaveLength(0);
		});

		it('keeps toast with duration 0 active indefinitely', () => {
			const toastState = createToastState();

			toastState.controller.showToast(makeToastInput({ duration: 0 }));
			expect(toastState.toasts).toHaveLength(1);
			expect(vi.getTimerCount()).toBe(0);

			vi.advanceTimersByTime(60_000);
			expect(toastState.toasts).toHaveLength(1);
		});
	});

	describe('dismissToast', () => {
		it('removes the matching toast and cancels its timer', () => {
			const toastState = createToastState();

			toastState.controller.showToast(makeToastInput());
			expect(toastState.toasts).toHaveLength(1);
			expect(vi.getTimerCount()).toBe(1);

			toastState.controller.dismissToast(toastState.toasts[0].id);
			expect(toastState.toasts).toHaveLength(0);
			expect(vi.getTimerCount()).toBe(0);
		});

		it('is a no-op for an unknown toast id', () => {
			const toastState = createToastState();

			toastState.controller.showToast(makeToastInput());
			expect(toastState.toasts).toHaveLength(1);
			expect(vi.getTimerCount()).toBe(1);

			toastState.controller.dismissToast('unknown-id');
			expect(toastState.toasts).toHaveLength(1);
			expect(vi.getTimerCount()).toBe(1);
		});
	});

	describe('clear', () => {
		it('cancels all pending timers and empties toasts', () => {
			const toastState = createToastState();

			toastState.controller.showToast(makeToastInput());
			toastState.controller.showToast(makeToastInput());
			expect(toastState.toasts).toHaveLength(2);
			expect(vi.getTimerCount()).toBe(2);

			toastState.clear();
			expect(toastState.toasts).toHaveLength(0);
			expect(vi.getTimerCount()).toBe(0);
		});
	});

	describe('pauseToast', () => {
		it('suspends timer and keeps toast active while paused', () => {
			const toastState = createToastState();

			toastState.controller.showToast(makeToastInput({ duration: 1_000 }));
			expect(toastState.toasts).toHaveLength(1);
			expect(vi.getTimerCount()).toBe(1);

			vi.advanceTimersByTime(250);
			toastState.pauseToast(toastState.toasts[0].id);
			expect(vi.getTimerCount()).toBe(0);

			vi.advanceTimersByTime(60_000);
			expect(toastState.toasts).toHaveLength(1);
		});

		it('is a no-op when already paused', () => {
			const toastState = createToastState();

			toastState.controller.showToast(makeToastInput({ duration: 1_000 }));
			expect(toastState.toasts).toHaveLength(1);
			expect(vi.getTimerCount()).toBe(1);

			vi.advanceTimersByTime(250);
			toastState.pauseToast(toastState.toasts[0].id);
			expect(vi.getTimerCount()).toBe(0);

			vi.advanceTimersByTime(500);
			toastState.pauseToast(toastState.toasts[0].id);
			expect(vi.getTimerCount()).toBe(0);

			toastState.resumeToast(toastState.toasts[0].id);
			vi.advanceTimersByTime(749);
			expect(toastState.toasts).toHaveLength(1);

			vi.advanceTimersByTime(1);
			expect(toastState.toasts).toHaveLength(0);
		});

		it('is a no-op for an unknown toast id', () => {
			const toastState = createToastState();

			toastState.controller.showToast(makeToastInput());
			expect(toastState.toasts).toHaveLength(1);
			expect(vi.getTimerCount()).toBe(1);

			toastState.pauseToast('unknown-id');
			expect(vi.getTimerCount()).toBe(1);
		});
	});

	describe('resumeToast', () => {
		it('resumes timer and dismisses after remaining duration', () => {
			const toastState = createToastState();

			toastState.controller.showToast(makeToastInput({ duration: 1_000 }));
			expect(toastState.toasts).toHaveLength(1);
			expect(vi.getTimerCount()).toBe(1);

			vi.advanceTimersByTime(250);
			toastState.pauseToast(toastState.toasts[0].id);
			expect(vi.getTimerCount()).toBe(0);

			toastState.resumeToast(toastState.toasts[0].id);
			expect(vi.getTimerCount()).toBe(1);

			vi.advanceTimersByTime(749);
			expect(toastState.toasts).toHaveLength(1);

			vi.advanceTimersByTime(1);
			expect(toastState.toasts).toHaveLength(0);
		});

		it('is a no-op when not paused', () => {
			const toastState = createToastState();

			toastState.controller.showToast(makeToastInput());
			expect(toastState.toasts).toHaveLength(1);
			expect(vi.getTimerCount()).toBe(1);

			toastState.resumeToast(toastState.toasts[0].id);
			expect(vi.getTimerCount()).toBe(1);
		});

		it('is a no-op for an unknown toast id', () => {
			const toastState = createToastState();

			toastState.controller.showToast(makeToastInput());
			expect(toastState.toasts).toHaveLength(1);
			expect(vi.getTimerCount()).toBe(1);

			toastState.resumeToast('unknown-id');
			expect(vi.getTimerCount()).toBe(1);
		});
	});
});
