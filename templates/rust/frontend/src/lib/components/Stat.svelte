<script lang="ts">
  let { label, value, hint = "" }: { label: string; value: string; hint?: string } = $props();
</script>

<div class="card flex flex-col gap-1 px-4 py-3">
  <span class="label">{label}</span>
  <span class="text-xl font-semibold tabular-nums">{value}</span>
  {#if hint}
    <span class="text-xs text-muted">{hint}</span>
  {/if}
</div>
