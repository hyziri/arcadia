<script lang="ts">
	import { page } from '$app/state';

	import { ErrorPage } from '#lib/ui';

	const status = $derived(page.status);
	const message = $derived(page.error?.message);
</script>

<ErrorPage {status} {message} />
