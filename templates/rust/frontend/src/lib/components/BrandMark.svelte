<script lang="ts">
  import { APP_NAME, monogram } from "#lib/brand.ts";

  let { size = 24 }: { size?: number } = $props();
  const letters = monogram(APP_NAME);
</script>

<!-- The app's initials on its accent; the favicon (vite.config.ts) draws the same. -->
<span
  class="inline-grid shrink-0 place-items-center rounded-md bg-accent font-semibold text-accent-ink"
  style:width="{size}px"
  style:height="{size}px"
  style:font-size="{letters.length > 1 ? size * 0.42 : size * 0.55}px"
  aria-hidden="true"
>
  {letters}
</span>
