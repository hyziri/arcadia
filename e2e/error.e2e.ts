import { expect, test } from '@playwright/test';

test.describe('error page', () => {
	test('renders 404 page for unknown route and navigates back home', async ({ page }) => {
		await page.goto('/nonexistent-route');

		await expect(page.getByRole('heading', { name: '404 | Not Found' })).toBeVisible();
		await expect(page.getByText('The page you are looking for does not exist.')).toBeVisible();

		await page.getByRole('link', { name: 'Back to home' }).click();
		await expect(page).toHaveURL('/');
		await expect(page.getByRole('heading', { name: 'Welcome to SvelteKit' })).toBeVisible();
	});
});
