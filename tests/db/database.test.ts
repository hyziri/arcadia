import { describe, expect, it, vi } from 'vitest';

vi.mock('$app/env', () => ({ browser: false, dev: false }));

import { getDatabase } from '#lib/db';
import { DatabaseError } from '#lib/error';

describe('getDatabase (non-browser)', () => {
	it('rejects with DatabaseError when called outside a browser', async () => {
		await expect(getDatabase()).rejects.toThrow(DatabaseError);
	});
});
