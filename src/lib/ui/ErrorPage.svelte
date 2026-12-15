<!--
@component
Full-page error view displaying an HTTP status, message, and link back to home.
-->
<script lang="ts">
	import { resolve } from '$app/paths';

	import { House } from '@lucide/svelte';

	interface Props {
		/** HTTP status code used for the heading and fallback message selection. */
		status: number;
		/** Optional detail message; omitted or redundant labels fall back to default. */
		message?: string;
	}

	const STATUS_LABELS: Record<number, string> = {
		400: 'Bad Request',
		404: 'Not Found',
		500: 'Internal Error'
	};

	let { status, message }: Props = $props();

	const label = $derived(STATUS_LABELS[status] ?? 'Error');
	const trimmedMessage = $derived(message?.trim());
	const displayMessage = $derived(
		trimmedMessage && trimmedMessage !== label
			? trimmedMessage
			: status === 404
				? 'The page you are looking for does not exist.'
				: 'Something went wrong.'
	);
</script>

<div class="flex h-full w-full flex-col items-center justify-center gap-4">
	<div class="flex flex-col items-center gap-2">
		<h1 class="text-2xl font-bold">{status} | {label}</h1>
		<p class="text-base-content/70">{displayMessage}</p>
	</div>
	<a href={resolve('/')} class="btn btn-outline btn-sm">
		<House size={16} aria-hidden="true" />
		<span>Back to home</span>
	</a>
</div>
