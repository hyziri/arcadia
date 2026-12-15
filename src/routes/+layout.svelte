<script lang="ts">
	import { onMount } from 'svelte';

	import { getDatabase } from '#lib/db';
	import favicon from '#lib/assets/favicon.svg';

	import type { LayoutProps } from './$types';
	import './layout.css';

	let { children }: LayoutProps = $props();

	onMount(() => {
		void getDatabase().catch(() => {
			// TODO render error toast on error
		});
	});
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
</svelte:head>

<main class="h-dvh w-full">
	{@render children()}
</main>
