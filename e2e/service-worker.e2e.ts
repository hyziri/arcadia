import { expect, test } from '@playwright/test';

test.describe('service worker', () => {
	test('registers in production and serves the app offline', async ({ page, context }) => {
		await page.goto('/');

		await page.evaluate(() => navigator.serviceWorker.ready);
		await page.reload();

		const hasController = await page.evaluate(
			() => navigator.serviceWorker.controller !== null
		);
		expect(hasController).toBe(true);

		await context.setOffline(true);
		await page.reload();

		await expect(page.getByRole('heading', { name: 'Welcome to SvelteKit' })).toBeVisible();

		await page.goto('/offline-sub-route');
		await expect(page.getByRole('heading', { name: '404' })).toBeVisible();

		await context.setOffline(false);
	});
});
