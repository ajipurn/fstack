<script lang="ts">
  import { onMount } from "svelte";
  import { errorMessage, get } from "#lib/api.ts";
  import BarChart from "#lib/components/BarChart.svelte";
  import Stat from "#lib/components/Stat.svelte";
  import StatusBadge from "#lib/components/StatusBadge.svelte";
  import { ago, count, ms, shortDay, tokens, usd } from "#lib/format.ts";
  import type { Call, UsageSummary } from "#lib/types.ts";

  let summary = $state<UsageSummary | null>(null);
  let calls = $state<Call[] | null>(null);
  let error = $state("");

  onMount(async () => {
    try {
      [summary, calls] = await Promise.all([get<UsageSummary>("/usage/summary"), get<Call[]>("/usage/calls?limit=50")]);
    } catch (failure) {
      error = errorMessage(failure);
    }
  });

  // Always the last 14 days (UTC, as the API groups them), with quiet days at zero.
  const bars = $derived.by(() => {
    const byDay = new Map((summary?.days ?? []).map((day) => [day.day, day]));
    return Array.from({ length: 14 }, (_, index) => {
      const date = new Date(Date.now() - (13 - index) * 86_400_000).toISOString().slice(0, 10);
      const day = byDay.get(date) ?? { day: date, calls: 0, tokens: 0, cost_usd: null };
      return {
        label: shortDay(day.day),
        value: day.calls,
        title: `${shortDay(day.day)}: ${count(day.calls)} calls, ${tokens(day.tokens)} tokens, ${usd(day.cost_usd)}`,
      };
    });
  });
</script>

<svelte:head><title>Usage</title></svelte:head>

<div class="flex flex-col gap-6">
  <header class="flex flex-col gap-1">
    <h1 class="text-xl font-semibold">Usage</h1>
    <p class="text-muted">
      Every request to the model, with tokens, cost and latency. Prices come from the <code>APP_LLM_*_RATE</code>
      settings.
    </p>
  </header>

  {#if error}
    <p class="text-danger-ink" role="alert">{error}</p>
  {/if}

  {#if summary}
    <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Stat label="Calls" value={count(summary.calls)} hint={summary.errors ? `${summary.errors} failed` : "all time"} />
      <Stat label="Tokens" value={tokens(summary.input_tokens + summary.output_tokens)} hint="{tokens(summary.input_tokens)} in · {tokens(summary.output_tokens)} out" />
      <Stat label="Spend" value={usd(summary.cost_usd)} hint={summary.unpriced ? `${summary.unpriced} unpriced` : "all time"} />
      <Stat label="Avg latency" value={ms(summary.avg_latency_ms)} />
    </div>

    <section class="card flex flex-col gap-3 p-4">
      <h2 class="label">Calls per day, last 14 days</h2>
      <BarChart {bars} />
    </section>
  {/if}

  <section class="flex flex-col gap-3">
    <h2 class="label">Recent calls</h2>
    {#if calls === null}
      <p class="text-muted">Loading…</p>
    {:else if calls.length === 0}
      <p class="text-muted">No model calls yet.</p>
    {:else}
      <div class="card overflow-x-auto">
        <table class="w-full text-left">
          <thead class="border-b border-line text-xs text-muted">
            <tr>
              <th class="px-4 py-2 font-medium">When</th>
              <th class="px-4 py-2 font-medium">Model</th>
              <th class="px-4 py-2 font-medium">Status</th>
              <th class="px-4 py-2 text-right font-medium">Tokens in / out</th>
              <th class="px-4 py-2 text-right font-medium">Cost</th>
              <th class="px-4 py-2 text-right font-medium">Latency</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-line">
            {#each calls as call (call.id)}
              <tr>
                <td class="px-4 py-2 whitespace-nowrap text-muted">{ago(call.created_at)}</td>
                <td class="px-4 py-2">
                  <a href={call.run_id ? `/runs/${call.run_id}` : undefined} class="hover:underline">
                    <code>{call.model}</code>
                  </a>
                  <span class="text-xs text-faint">{call.provider}</span>
                </td>
                <td class="px-4 py-2" title={call.error ?? undefined}><StatusBadge status={call.status} /></td>
                <td class="px-4 py-2 text-right tabular-nums">
                  {tokens(call.input_tokens)} / {tokens(call.output_tokens)}
                </td>
                <td class="px-4 py-2 text-right tabular-nums">{usd(call.cost_usd, { precise: true })}</td>
                <td class="px-4 py-2 text-right tabular-nums">{ms(call.latency_ms)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>
</div>
