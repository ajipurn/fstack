<script lang="ts">
  import { APP_NAME } from "#lib/brand.ts";
  import { errorMessage } from "#lib/api.ts";
  import { signIn } from "#lib/session.svelte.ts";
  import BrandMark from "./BrandMark.svelte";

  let key = $state("");
  let error = $state("");
  let busy = $state(false);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    busy = true;
    error = "";
    try {
      await signIn(key.trim());
    } catch (failure) {
      error = errorMessage(failure);
    } finally {
      busy = false;
    }
  }
</script>

<main class="grid min-h-dvh place-items-center px-5">
  <form class="card flex w-full max-w-sm flex-col gap-4 p-6" onsubmit={submit}>
    <div class="flex items-center gap-2.5">
      <BrandMark size={28} />
      <h1 class="text-lg font-semibold">{APP_NAME}</h1>
    </div>
    <label class="flex flex-col gap-1.5">
      <span class="label">Access key</span>
      <input
        class="field font-mono"
        type="password"
        autocomplete="current-password"
        bind:value={key}
        placeholder="APP_ACCESS_KEY from backend/.env"
      />
    </label>
    {#if error}
      <p class="text-danger-ink" role="alert">{error}</p>
    {/if}
    <button type="submit" class="btn btn-primary" disabled={busy || !key.trim()}>Sign in</button>
  </form>
</main>
