<script lang="ts">
	import { dev } from '$app/env';
	import { onDestroy, onMount } from 'svelte';

	import { Capacitor } from '@capacitor/core';

	import { getDatabase } from '#lib/db';
	import { describeError } from '#lib/error';
	import { getLogger } from '#lib/logger';
	import { Toast as ToastView } from '#lib/ui';
	import { createToastState, setToastContext } from '#lib/state';
	import favicon from '#lib/assets/favicon.svg';

	import type { LayoutProps } from './$types';
	import './layout.css';

	const log = getLogger('routes/layout');

	let { children }: LayoutProps = $props();

	const toastState = createToastState();
	setToastContext(toastState.controller);

	onMount(() => {
		if (
			!dev &&
			!Capacitor.isNativePlatform() &&
			!('__TAURI_INTERNALS__' in window) &&
			'serviceWorker' in navigator
		) {
			void navigator.serviceWorker.register('/service-worker.js').catch((error: unknown) => {
				log.warn('Service worker registration failed; offline caching disabled', {
					err: error
				});
			});
		}

		void getDatabase().catch((error: unknown) => {
			toastState.controller.showToast({
				kind: 'error',
				message: describeError(error, 'Failed to connect to database'),
				duration: 0
			});
		});
	});

	onDestroy(() => toastState.clear());
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
</svelte:head>

<div class="h-dvh w-full">
	<main class="h-full w-full">
		{@render children()}
	</main>
	<ToastView
		toasts={toastState.toasts}
		dismissToast={toastState.controller.dismissToast}
		pauseToast={toastState.pauseToast}
		resumeToast={toastState.resumeToast}
	/>
</div>
