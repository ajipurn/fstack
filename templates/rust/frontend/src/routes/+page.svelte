<script lang="ts">
  import { onMount } from "svelte";
  import { goto } from "$app/navigation";
  import { errorMessage, get, post } from "#lib/api.ts";
  import StatusBadge from "#lib/components/StatusBadge.svelte";
  import { ago } from "#lib/format.ts";
  import type { Agent, RunSummary } from "#lib/types.ts";

  const examples = [
    "How much have we spent on the model so far, and what time is it in UTC?",
    "Save a note for the team: the launch moves to Friday.",
  ];

  let agent = $state<Agent | null>(null);
  let runs = $state<RunSummary[] | null>(null);
  let question = $state("");
  let busy = $state(false);
  let error = $state("");

  async function load() {
    try {
      [agent, runs] = await Promise.all([get<Agent>("/agent"), get<RunSummary[]>("/agent/runs")]);
    } catch (failure) {
      error = errorMessage(failure);
    }
  }

  onMount(() => {
    load();
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  });

  async function ask(event: SubmitEvent) {
    event.preventDefault();
    busy = true;
    error = "";
    try {
      const { id } = await post<{ id: string }>("/agent/runs", { question });
      await goto(`/runs/${id}`);
    } catch (failure) {
      error = errorMessage(failure);
      busy = false;
    }
  }
</script>

<svelte:head><title>Agent</title></svelte:head>

<div class="flex flex-col gap-8">
  <header class="flex flex-col gap-1">
    <h1 class="text-xl font-semibold">Agent</h1>
    <p class="text-muted">
      Each question is a durable run: every model turn and tool call is recorded, so a restart picks it up where it
      stopped. Saving a note waits for your approval.
    </p>
  </header>

  {#if agent && !agent.model}
    <p class="rounded-md border border-warn/40 bg-warn-soft px-3 py-2 text-warn-ink">
      Set <code>APP_LLM_MODEL</code> and <code>APP_LLM_API_KEY</code> in <code>backend/.env</code>, then restart the
      API. Until then every run fails at its first step.
    </p>
  {/if}

  <form class="card flex flex-col gap-3 p-4" onsubmit={ask}>
    <textarea
      class="field min-h-24 resize-y"
      bind:value={question}
      placeholder="Ask the agent something…"
      maxlength="2000"
    ></textarea>
    <div class="flex flex-wrap items-center gap-2">
      <button type="submit" class="btn btn-primary" disabled={busy || !question.trim()}>Ask</button>
      {#each examples as example (example)}
        <button
          type="button"
          class="rounded-full border border-line px-2.5 py-1 text-xs text-muted transition-colors hover:border-line-3 hover:text-ink"
          onclick={() => (question = example)}
        >
          {example}
        </button>
      {/each}
      {#if agent?.model}
        <span class="ml-auto text-xs text-muted">{agent.provider} · <code>{agent.model}</code></span>
      {/if}
    </div>
    {#if error}
      <p class="text-danger-ink" role="alert">{error}</p>
    {/if}
  </form>

  <section class="flex flex-col gap-3">
    <h2 class="label">Recent runs</h2>
    {#if runs === null}
      <p class="text-muted">Loading…</p>
    {:else if runs.length === 0}
      <p class="text-muted">No runs yet. Ask something above.</p>
    {:else}
      <ul class="card divide-y divide-line overflow-hidden">
        {#each runs as run (run.id)}
          <li>
            <a href="/runs/{run.id}" class="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-surface-2">
              <StatusBadge status={run.status} />
              <span class="min-w-0 flex-1 truncate">{run.question}</span>
              <time class="shrink-0 text-xs text-muted" datetime={run.created_at}>{ago(run.created_at)}</time>
            </a>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
</div>
