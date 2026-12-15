import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { ErrorPage } from '#lib/ui';

const STATUS_404_LABEL = 'Not Found';
const STATUS_500_LABEL = 'Internal Error';
const FALLBACK_STATUS_LABEL = 'Error';

const DEFAULT_404_MESSAGE = 'The page you are looking for does not exist.';
const FALLBACK_MESSAGE = 'Something went wrong.';

describe('ErrorPage', () => {
	it('renders mapped status label and custom message', async () => {
		const status = 500;
		const message = 'Database failed to initialize.';
		const screen = await render(ErrorPage, {
			status,
			message
		});

		await expect
			.element(screen.getByRole('heading', { name: `${status} | ${STATUS_500_LABEL}` }))
			.toBeVisible();
		await expect.element(screen.getByText(message)).toBeVisible();
	});

	it('falls back to generic label for unmapped status codes', async () => {
		const status = 418;
		const message = "I'm a teapot.";
		const screen = await render(ErrorPage, {
			status,
			message
		});

		await expect
			.element(screen.getByRole('heading', { name: `${status} | ${FALLBACK_STATUS_LABEL}` }))
			.toBeVisible();
		await expect.element(screen.getByText(message)).toBeVisible();
	});

	it('uses 404 fallback copy when message is omitted', async () => {
		const status = 404;
		const screen = await render(ErrorPage, {
			status,
			message: undefined
		});

		await expect
			.element(screen.getByRole('heading', { name: `${status} | ${STATUS_404_LABEL}` }))
			.toBeVisible();
		await expect.element(screen.getByText(DEFAULT_404_MESSAGE)).toBeVisible();
	});

	it('uses 404 fallback copy when message matches label', async () => {
		const screen = await render(ErrorPage, {
			status: 404,
			message: STATUS_404_LABEL
		});

		await expect.element(screen.getByText(DEFAULT_404_MESSAGE)).toBeVisible();
	});

	it('uses fallback copy when message is whitespace-only', async () => {
		const screen = await render(ErrorPage, {
			status: 500,
			message: '	'
		});

		await expect.element(screen.getByText(FALLBACK_MESSAGE)).toBeVisible();
	});

	it('uses generic fallback copy for non-404 when message matches label', async () => {
		const status = 500;
		const screen = await render(ErrorPage, {
			status,
			message: STATUS_500_LABEL
		});

		await expect
			.element(screen.getByRole('heading', { name: `${status} | ${STATUS_500_LABEL}` }))
			.toBeVisible();
		await expect.element(screen.getByText(FALLBACK_MESSAGE)).toBeVisible();
	});

	it('renders home navigation link', async () => {
		const screen = await render(ErrorPage, { status: 404 });

		await expect
			.element(screen.getByRole('link', { name: 'Back to home' }))
			.toHaveAttribute('href', '/');
	});
});
