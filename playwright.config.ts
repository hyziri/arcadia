import { defineConfig } from '@playwright/test';

const baseURL = process.env.PLAYWRIGHT_BASE_URL;

export default defineConfig({
	webServer: baseURL ? undefined : { command: 'npm run build && npm run preview', port: 4173 },
	testMatch: '**/*.e2e.{ts,js}',
	use: {
		baseURL,
		screenshot: 'only-on-failure',
		trace: 'retain-on-failure'
	}
});
