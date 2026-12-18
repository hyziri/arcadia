import { expect, test } from '@playwright/test';

const DB_ERROR_MESSAGE = 'Failed to connect to database: local storage unavailable';

test.describe('layout database error toast', () => {
	test('displays and dismisses persistent error toast when database connection fails on load', async ({
		page
	}) => {
		await page.addInitScript(() => {
			Object.defineProperty(window, 'indexedDB', {
				value: {
					open: () => {
						throw new DOMException('IndexedDB blocked', 'SecurityError');
					}
				},
				configurable: true
			});
		});

		await page.goto('/');

		const toastContainer = page.locator('[data-toast]');
		await expect(toastContainer).toBeAttached();

		const alertToast = toastContainer.getByRole('alert');
		await expect(alertToast).toBeVisible();
		await expect(alertToast).toContainText(DB_ERROR_MESSAGE);

		await alertToast.getByRole('button', { name: 'Dismiss notification' }).click();
		await expect(alertToast).toHaveCount(0);
	});

	test('does not display error toast when database connects successfully', async ({ page }) => {
		await page.goto('/');

		await expect(page.getByRole('heading', { name: 'Welcome to SvelteKit' })).toBeVisible();

		const toastContainer = page.locator('[data-toast]');
		await expect(toastContainer).toBeAttached();
		await expect(toastContainer.locator(':scope > *')).toHaveCount(0);
	});
});
