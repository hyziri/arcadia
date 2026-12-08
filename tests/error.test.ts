import * as v from 'valibot';
import { describe, expect, it } from 'vitest';

import { summarizeIssues } from '#lib/error';

describe('summarizeIssues', () => {
	it('maps nested issue metadata and omits raw input values', () => {
		const schema = v.object({
			user: v.object({
				secretToken: v.pipe(v.string(), v.minLength(10))
			})
		});
		const secret = 'hunter2';
		const result = v.safeParse(schema, { user: { secretToken: secret } });
		expect(result.success).toBe(false);
		if (result.success) return;

		const summaries = summarizeIssues(result.issues);

		expect(summaries).toHaveLength(1);
		expect(summaries[0]).toMatchObject({
			path: 'user.secretToken',
			kind: 'validation',
			type: 'min_length',
			expected: '>=10',
			received: String(secret.length)
		});
		expect(summaries[0].message.length).toBeGreaterThan(0);
		expect(JSON.stringify(summaries)).not.toContain(secret);
		expect(summaries[0]).not.toHaveProperty('input');
	});

	it('defaults path to an empty string for root-level issues', () => {
		const result = v.safeParse(v.string(), 42);
		expect(result.success).toBe(false);
		if (result.success) return;

		const summaries = summarizeIssues(result.issues);

		expect(summaries).toHaveLength(1);
		expect(summaries[0]).toMatchObject({
			path: '',
			kind: 'schema',
			type: 'string',
			expected: 'string',
			received: '42'
		});
		expect(summaries[0].message.length).toBeGreaterThan(0);
		expect(summaries[0]).not.toHaveProperty('input');
	});

	it('returns an empty array when given no issues', () => {
		expect(summarizeIssues([])).toEqual([]);
	});
});
