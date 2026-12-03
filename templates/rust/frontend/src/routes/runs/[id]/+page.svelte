<script lang="ts">
  import { page } from "$app/state";
  import { errorMessage, get, post } from "#lib/api.ts";
  import StatusBadge from "#lib/components/StatusBadge.svelte";
  import { ms, tokens, usd } from "#lib/format.ts";
  import type { Decision, Run, Step } from "#lib/types.ts";

  const id = $derived(page.params.id ?? "");
  let run = $state<Run | null>(null);
  let error = $state("");
  let deciding = $state(false);

  const moving = $derived(run === null || run.status === "queued" || run.status === "running");

  async function load() {
    try {
      run = await get<Run>(`/agent/runs/${id}`);
    } catch (failure) {
      error = errorMessage(failure);
    }
  }

  // Poll while a worker has the run; a waiting or finished run only changes when someone acts.
  $effect(() => {
    load();
    if (!moving) return;
    const timer = setInterval(load, 1000);
    return () => clearInterval(timer);
  });

  async function decide(decision: Decision) {
    deciding = true;
    try {
      await post(`/agent/runs/${id}/approval`, { decision });
      await load();
    } catch (failure) {
      error = errorMessage(failure);
    } finally {
      deciding = false;
    }
  }

  function summary(step: Step): string {
    if (step.kind === "approval") return String(step.output);
    if (step.kind === "tool") return String(step.output);
    const reply = step.output as { text?: string | null; tool_calls?: { fn_name: string }[] };
    if (reply.tool_calls?.length) return `Calls ${reply.tool_calls.map((call) => call.fn_name).join(", ")}`;
    return reply.text ?? "";
  }

  function duration(step: Step): string {
    return ms(new Date(step.finished_at).getTime() - new Date(step.started_at).getTime());
  }
</script>

<svelte:head><title>Run</title></svelte:head>

<div class="flex flex-col gap-6">
  <a href="/" class="text-muted hover:text-ink">← All runs</a>

  {#if error}
    <p class="text-danger-ink" role="alert">{error}</p>
  {/if}

  {#if run}
    <header class="flex flex-col gap-2">
      <div class="flex items-center gap-2">
        <StatusBadge status={run.status} />
        <code class="text-xs text-faint">{run.id}</code>
      </div>
      <h1 class="text-xl font-semibold">{run.question}</h1>
    </header>

    {#if run.status === "waiting" && run.awaiting}
      <section class="flex flex-col gap-3 rounded-lg border border-warn/40 bg-warn-soft p-4 text-warn-ink">
        <p class="font-medium">The agent wants to:</p>
        <p>{run.awaiting}</p>
        <div class="flex gap-2">
          <button type="button" class="btn btn-primary" disabled={deciding} onclick={() => decide("approved")}>
            Approve
          </button>
          <button type="button" class="btn btn-secondary" disabled={deciding} onclick={() => decide("rejected")}>
            Reject
          </button>
        </div>
      </section>
    {/if}

    {#if run.answer}
      <section class="card flex flex-col gap-2 p-4">
        <h2 class="label">Answer</h2>
        <p class="whitespace-pre-wrap leading-relaxed">{run.answer}</p>
      </section>
    {/if}

    {#if run.error}
      <p class="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-danger-ink">{run.error}</p>
    {/if}

    <section class="flex flex-col gap-3">
      <div class="flex items-baseline justify-between">
        <h2 class="label">Steps</h2>
        <span class="text-xs text-muted">
          {run.usage.calls} model calls · {tokens(run.usage.input_tokens)} in · {tokens(run.usage.output_tokens)} out ·
          {usd(run.usage.cost_usd, { precise: true })}
        </span>
      </div>
      <ol class="flex flex-col gap-2">
        {#each run.steps as step (step.name)}
          <li class="card flex flex-col gap-1 px-4 py-2.5">
            <div class="flex items-baseline justify-between gap-4">
              <span class="font-medium">
                <span class="mr-1.5 text-ok">✓</span>{step.name}
              </span>
              <span class="shrink-0 text-xs text-muted">
                {step.tries > 1 ? `${step.tries} tries · ` : ""}{duration(step)}
              </span>
            </div>
            {#if summary(step)}
              <p class="line-clamp-3 text-muted">{summary(step)}</p>
            {/if}
          </li>
        {/each}
        {#if moving}
          <li class="px-1 text-xs text-muted">Working…</li>
        {/if}
      </ol>
    </section>
  {:else if !error}
    <p class="text-muted">Loading…</p>
  {/if}
</div>
