import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { type Toast } from '#lib/state';
import { Toast as ToastView } from '#lib/ui';

import { makeToast } from '../common';

describe('Toast', () => {
	it('renders no alert or status items when toasts is empty', async () => {
		const screen = await render(ToastView, {
			toasts: [],
			dismissToast: () => {},
			pauseToast: () => {},
			resumeToast: () => {}
		});

		const container = screen.container.querySelector('[data-toast]');
		expect(container).not.toBeNull();
		expect(container?.children).toHaveLength(0);
	});

	it('renders single toast message', async () => {
		const toast: Toast = makeToast();
		const screen = await render(ToastView, {
			toasts: [toast],
			dismissToast: () => {},
			pauseToast: () => {},
			resumeToast: () => {}
		});

		await expect.element(screen.getByText(toast.message)).toBeVisible();
		await expect
			.element(screen.getByRole('button', { name: 'Dismiss notification' }))
			.toBeVisible();
	});

	it('renders multiple toasts', async () => {
		const firstToast: Toast = makeToast({ id: '1', message: 'First' });
		const secondToast: Toast = makeToast({ id: '2', message: 'Second' });
		const screen = await render(ToastView, {
			toasts: [firstToast, secondToast],
			dismissToast: () => {},
			pauseToast: () => {},
			resumeToast: () => {}
		});

		await expect.element(screen.getByText(firstToast.message)).toBeVisible();
		await expect.element(screen.getByText(secondToast.message)).toBeVisible();
	});

	it.each([
		{ kind: 'success', expectedClass: 'alert-success', expectedRole: 'status' },
		{ kind: 'error', expectedClass: 'alert-error', expectedRole: 'alert' },
		{ kind: 'info', expectedClass: 'alert-info', expectedRole: 'status' },
		{ kind: 'warning', expectedClass: 'alert-warning', expectedRole: 'status' }
	] as const)(
		'renders $kind toast with $expectedClass and $expectedRole role',
		async ({ kind, expectedClass, expectedRole }) => {
			const toast = makeToast({ kind });
			const screen = await render(ToastView, {
				toasts: [toast],
				dismissToast: () => {},
				pauseToast: () => {},
				resumeToast: () => {}
			});

			await expect
				.element(screen.getByRole(expectedRole).filter({ hasText: toast.message }))
				.toHaveClass(expectedClass);
		}
	);

	it('calls dismissToast with the clicked toast id when dismiss button is clicked', async () => {
		const dismissToast = vi.fn();
		const toast = makeToast({ id: 'toast-1' });
		const screen = await render(ToastView, {
			toasts: [toast],
			dismissToast,
			pauseToast: () => {},
			resumeToast: () => {}
		});

		await screen.getByRole('button', { name: 'Dismiss notification' }).click();

		expect(dismissToast).toHaveBeenCalledOnce();
		expect(dismissToast).toHaveBeenCalledWith(toast.id);
	});

	it('calls dismissToast with the matching toast id when multiple toasts are shown', async () => {
		const dismissToast = vi.fn();
		const firstToast: Toast = makeToast({ id: '1', message: 'First' });
		const secondToast: Toast = makeToast({ id: '2', message: 'Second' });
		const screen = await render(ToastView, {
			toasts: [firstToast, secondToast],
			dismissToast,
			pauseToast: () => {},
			resumeToast: () => {}
		});

		await screen
			.getByRole('status')
			.filter({ hasText: secondToast.message })
			.getByRole('button', { name: 'Dismiss notification' })
			.click();

		expect(dismissToast).toHaveBeenCalledOnce();
		expect(dismissToast).toHaveBeenCalledWith(secondToast.id);
	});

	it('calls pauseToast on mouseenter and resumeToast on mouseleave', async () => {
		const pauseToast = vi.fn();
		const resumeToast = vi.fn();
		const toast = makeToast({ id: 'hover-toast' });
		const screen = await render(ToastView, {
			toasts: [toast],
			dismissToast: () => {},
			pauseToast,
			resumeToast
		});

		const toastEl = screen.getByRole('status').element();
		toastEl.dispatchEvent(new MouseEvent('mouseenter'));

		expect(pauseToast).toHaveBeenCalledOnce();
		expect(pauseToast).toHaveBeenCalledWith(toast.id);
		expect(resumeToast).not.toHaveBeenCalled();

		toastEl.dispatchEvent(new MouseEvent('mouseleave'));

		expect(resumeToast).toHaveBeenCalledOnce();
		expect(resumeToast).toHaveBeenCalledWith(toast.id);
	});

	it('calls pauseToast on focusin and resumeToast on focusout', async () => {
		const pauseToast = vi.fn();
		const resumeToast = vi.fn();
		const toast = makeToast({ id: 'focus-toast' });
		const screen = await render(ToastView, {
			toasts: [toast],
			dismissToast: () => {},
			pauseToast,
			resumeToast
		});

		const dismissBtn = screen.getByRole('button', { name: 'Dismiss notification' }).element();
		dismissBtn.focus();

		expect(pauseToast).toHaveBeenCalledOnce();
		expect(pauseToast).toHaveBeenCalledWith(toast.id);
		expect(resumeToast).not.toHaveBeenCalled();

		dismissBtn.blur();

		expect(resumeToast).toHaveBeenCalledOnce();
		expect(resumeToast).toHaveBeenCalledWith(toast.id);
	});
});
