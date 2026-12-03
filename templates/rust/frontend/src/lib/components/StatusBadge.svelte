<script lang="ts">
  import type { RunStatus } from "#lib/types.ts";

  let { status }: { status: RunStatus | "ok" | "error" } = $props();

  const tones: Record<string, string> = {
    queued: "bg-surface-3 text-ink-2",
    running: "bg-info-soft text-info-ink",
    waiting: "bg-warn-soft text-warn-ink",
    completed: "bg-ok-soft text-ok-ink",
    ok: "bg-ok-soft text-ok-ink",
    failed: "bg-danger-soft text-danger-ink",
    error: "bg-danger-soft text-danger-ink",
  };
</script>

<span class="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium {tones[status]}">{status}</span>
