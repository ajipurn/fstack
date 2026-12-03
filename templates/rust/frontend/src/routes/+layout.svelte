<script lang="ts">
  import "../app.css";
  import favicon from "virtual:favicon";
  import { onMount, type Snippet } from "svelte";
  import { errorMessage } from "#lib/api.ts";
  import Shell from "#lib/components/Shell.svelte";
  import SignIn from "#lib/components/SignIn.svelte";
  import { loadSession, session, watchSignOut } from "#lib/session.svelte.ts";

  let { children }: { children: Snippet } = $props();
  let error = $state("");

  onMount(() => {
    loadSession().catch((failure: unknown) => (error = errorMessage(failure)));
    return watchSignOut();
  });
</script>

<svelte:head>
  <link rel="icon" href={favicon} />
</svelte:head>

{#if error}
  <p class="grid min-h-dvh place-items-center px-5 text-danger-ink">{error}</p>
{:else if session.current === null}
  <SignIn />
{:else if session.current}
  <Shell>{@render children()}</Shell>
{/if}
