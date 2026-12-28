import * as v from 'valibot';
import { describe, expect, it } from 'vitest';

import {
	AppError,
	ConflictError,
	CorruptRecordError,
	CryptoError,
	DatabaseError,
	describeError,
	NotFoundError,
	summarizeIssues,
	TransactionError,
	ValidationError
} from '#lib/error';

const ERROR_ACTION = 'Failed to load chats';

describe('error hierarchy', () => {
	it.each([
		{ ErrorClass: DatabaseError, expectedName: 'DatabaseError' },
		{ ErrorClass: CorruptRecordError, expectedName: 'CorruptRecordError' },
		{ ErrorClass: TransactionError, expectedName: 'TransactionError' },
		{ ErrorClass: ValidationError, expectedName: 'ValidationError' },
		{ ErrorClass: NotFoundError, expectedName: 'NotFoundError' },
		{ ErrorClass: ConflictError, expectedName: 'ConflictError' },
		{ ErrorClass: CryptoError, expectedName: 'CryptoError' }
	])('$expectedName extends AppError and sets name', ({ ErrorClass, expectedName }) => {
		const err = new ErrorClass('test');
		expect(err).toBeInstanceOf(AppError);
		expect(err).toBeInstanceOf(Error);
		expect(err.name).toBe(expectedName);
	});

	it.each([CorruptRecordError, TransactionError])('%s extends DatabaseError', (ErrorClass) => {
		expect(new ErrorClass('test')).toBeInstanceOf(DatabaseError);
	});
});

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

describe('describeError', () => {
	it('describes user-facing DatabaseError reason with action', () => {
		expect(
			describeError(new DatabaseError('Database connection failed'), ERROR_ACTION)
		).toEqual(`${ERROR_ACTION}: local storage unavailable`);
	});

	it('describes user-facing CorruptRecordError reason with action', () => {
		expect(describeError(new CorruptRecordError('Corrupt repo record'), ERROR_ACTION)).toEqual(
			`${ERROR_ACTION}: stored data is corrupt`
		);
	});

	it('describes user-facing TransactionError reason as DatabaseError', () => {
		expect(
			describeError(
				new TransactionError('Supplied transaction must be opened in readwrite mode'),
				ERROR_ACTION
			)
		).toEqual(`${ERROR_ACTION}: local storage unavailable`);
	});

	it('describes user-facing ValidationError reason with action', () => {
		expect(
			describeError(
				new ValidationError('Commit cannot reference itself as its parent'),
				ERROR_ACTION
			)
		).toEqual(`${ERROR_ACTION}: the data is invalid`);
	});

	it('describes user-facing NotFoundError reason with action', () => {
		expect(describeError(new NotFoundError('Chat does not exist'), ERROR_ACTION)).toEqual(
			`${ERROR_ACTION}: the requested item was not found`
		);
	});

	it('describes user-facing ConflictError reason with action', () => {
		expect(
			describeError(
				new ConflictError('Commit parent (null) does not match ref (main) head (abc)'),
				ERROR_ACTION
			)
		).toEqual(`${ERROR_ACTION}: the operation conflicted with current state`);
	});

	it('describes user-facing CryptoError reason with action', () => {
		expect(
			describeError(new CryptoError('Failed to compute SHA-256 digest'), ERROR_ACTION)
		).toEqual(`${ERROR_ACTION}: cryptographic operation failed`);
	});

	it('describes only action when error is unknown', () => {
		expect(describeError(new Error('unknown error'), ERROR_ACTION)).toEqual(ERROR_ACTION);
	});
});
