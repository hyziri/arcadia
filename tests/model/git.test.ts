import { describe, expect, it } from 'vitest';
import * as v from 'valibot';

import { CommitSchema } from '#lib/model';

import { makeCommit, makeCommitId } from '../common';

describe('CommitSchema', () => {
	it('accepts a root commit with null parentId', () => {
		const commit = makeCommit({ parentId: null });
		expect(v.parse(CommitSchema, commit)).toEqual(commit);
	});

	it('accepts a commit whose parentId differs from id', () => {
		const commit = makeCommit({ id: makeCommitId(1), parentId: makeCommitId(2) });
		expect(v.parse(CommitSchema, commit)).toEqual(commit);
	});

	it('rejects a self-referencing commit and forwards the issue to parentId', () => {
		const id = makeCommitId(1);
		const result = v.safeParse(CommitSchema, makeCommit({ id, parentId: id }));

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.issues[0].path?.map((s) => s.key)).toEqual(['parentId']);
			expect(result.issues[0].message).toMatch(
				/Commit cannot reference itself as its parent/
			);
		}
	});
});
