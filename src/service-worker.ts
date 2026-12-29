/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />

import { version } from '$app/env';
import { assets, immutable, prerendered } from '$app/manifest';

const sw = self as unknown as ServiceWorkerGlobalScope;

const CACHE = `arcadia-${version}`;
const ASSETS = [...immutable, ...assets, ...prerendered].map((entry) =>
	entry.path.startsWith('/') ? entry.path : `/${entry.path}`
);
const ASSET_SET = new Set(ASSETS);
const PRECACHE_URLS = [...new Set([...ASSETS, '/'])];

sw.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const cache = await caches.open(CACHE);
			await cache.addAll(PRECACHE_URLS);
			await sw.skipWaiting();
		})()
	);
});

sw.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			for (const key of await caches.keys()) {
				if (key !== CACHE) {
					await caches.delete(key);
				}
			}
			await sw.clients.claim();
		})()
	);
});

sw.addEventListener('fetch', (event) => {
	if (event.request.method !== 'GET') return;

	const url = new URL(event.request.url);
	if (url.origin !== sw.location.origin) return;

	if (ASSET_SET.has(url.pathname)) {
		event.respondWith(serveAsset(event.request));
		return;
	}

	if (event.request.mode === 'navigate') {
		event.respondWith(serveNavigation(event.request));
	}
});

/** Serve build/static assets cache-first, falling back to network. */
async function serveAsset(request: Request): Promise<Response> {
	const cache = await caches.open(CACHE);
	const cached = await cache.match(request);
	if (cached !== undefined) {
		return cached;
	}

	const response = await fetch(request);
	if (response.ok) {
		await cache.put(request, response.clone());
	}
	return response;
}

/** Serve navigation requests network-first, falling back to cached SPA shell offline. */
async function serveNavigation(request: Request): Promise<Response> {
	const cache = await caches.open(CACHE);
	try {
		const response = await fetch(request);
		if (response.ok) {
			await cache.put(request, response.clone());
		}
		return response;
	} catch {
		const cached = (await cache.match(request)) ?? (await cache.match('/'));
		return cached ?? Response.error();
	}
}
