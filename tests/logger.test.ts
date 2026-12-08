import { afterEach, describe, expect, it, vi } from 'vitest';

const mockEnv = vi.hoisted(() => ({ dev: true }));

vi.mock('$app/env', () => mockEnv);

import { getLogger } from '#lib/logger';

describe('getLogger', () => {
	afterEach(() => {
		mockEnv.dev = true;
		vi.restoreAllMocks();
	});

	it('prefixes messages with module name and omits undefined meta', () => {
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const log = getLogger('api/chat');

		log.error('request failed');
		log.error('request failed', { status: 500 });

		expect(errorSpy).toHaveBeenNthCalledWith(1, '[api/chat]', 'request failed');
		expect(errorSpy).toHaveBeenNthCalledWith(2, '[api/chat]', 'request failed', {
			status: 500
		});
	});

	it('logs debug and trace via console.debug when dev is true', () => {
		mockEnv.dev = true;
		const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
		const traceSpy = vi.spyOn(console, 'trace').mockImplementation(() => {});
		const log = getLogger('api/chat');

		log.debug('loaded', { count: 3 });
		log.trace('enter');

		expect(debugSpy).toHaveBeenNthCalledWith(1, '[api/chat]', 'loaded', { count: 3 });
		expect(debugSpy).toHaveBeenNthCalledWith(2, '[api/chat]', 'enter');
		expect(traceSpy).not.toHaveBeenCalled();
	});

	it('suppresses debug and trace when dev is false while keeping warn and info', () => {
		mockEnv.dev = false;
		const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
		const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
		const log = getLogger('api/chat');

		log.debug('hidden');
		log.trace('hidden');
		log.warn('degraded', {
			reason: 'timeout'
		});
		log.info('initialized');

		expect(debugSpy).not.toHaveBeenCalled();
		expect(warnSpy).toHaveBeenCalledWith('[api/chat]', 'degraded', { reason: 'timeout' });
		expect(infoSpy).toHaveBeenCalledWith('[api/chat]', 'initialized');
	});
});
