<script lang="ts">
  type Bar = { label: string; value: number; title: string };

  let { bars }: { bars: Bar[] } = $props();
  const max = $derived(Math.max(1, ...bars.map((bar) => bar.value)));
</script>

{#if bars.every((bar) => bar.value === 0)}
  <p class="py-10 text-center text-muted">No calls in the last 14 days.</p>
{:else}
  <div class="flex h-40 items-end gap-1.5" role="img" aria-label="Model calls per day">
    {#each bars as bar (bar.label)}
      <div class="flex h-full min-w-0 flex-1 flex-col justify-end gap-1.5" title={bar.title}>
        <div
          class="mx-auto w-full max-w-8 rounded-t-sm transition-[height] duration-300 {bar.value
            ? 'bg-accent/80'
            : 'bg-line'}"
          style:height="{bar.value ? Math.max(3, (bar.value / max) * 100) : 1.5}%"
        ></div>
        <span class="truncate text-center text-2xs text-muted">{bar.label}</span>
      </div>
    {/each}
  </div>
{/if}
