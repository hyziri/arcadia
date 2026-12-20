<!--
@component
Top-centered toast notification stack supporting dismiss and hover/focus timer pause.
-->
<script lang="ts">
	import { fade } from 'svelte/transition';

	import { type Toast, type ToastKind } from '#lib/state';
	import { X } from '@lucide/svelte';

	interface Props {
		/** Active toast notifications to display in the stack. */
		toasts: Toast[];
		/** Dismisses a toast by its identifier. */
		dismissToast: (toastId: string) => void;
		/** Pauses the auto-dismiss timer for a toast while hovered or focused. */
		pauseToast: (toastId: string) => void;
		/** Resumes the auto-dismiss timer for a toast after hover or focus ends. */
		resumeToast: (toastId: string) => void;
	}

	let { toasts, dismissToast, pauseToast, resumeToast }: Props = $props();

	const alertClass: Record<ToastKind, string> = {
		success: 'alert-success',
		error: 'alert-error',
		info: 'alert-info',
		warning: 'alert-warning'
	};
</script>

<div
	data-toast
	class="toast toast-center toast-top z-50 mt-16 w-full max-w-md px-4"
	aria-live="polite"
>
	{#each toasts as toast (toast.id)}
		<div
			class={`alert ${alertClass[toast.kind]} flex w-full justify-between shadow-lg`}
			out:fade={{ duration: 200 }}
			role={toast.kind === 'error' ? 'alert' : 'status'}
			onmouseenter={() => pauseToast(toast.id)}
			onmouseleave={() => resumeToast(toast.id)}
			onfocusin={() => pauseToast(toast.id)}
			onfocusout={() => resumeToast(toast.id)}
		>
			<span>{toast.message}</span>

			<button
				class="btn btn-square btn-ghost text-inherit btn-sm hover:bg-current/10 focus:bg-transparent focus-visible:bg-current/10 focus-visible:ring-2"
				type="button"
				aria-label="Dismiss notification"
				onclick={() => dismissToast(toast.id)}
			>
				<X size={16} aria-hidden="true" />
			</button>
		</div>
	{/each}
</div>
