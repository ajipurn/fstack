<script lang="ts">
  import type { Snippet } from "svelte";
  import { page } from "$app/state";
  import { APP_NAME } from "#lib/brand.ts";
  import { signOut } from "#lib/session.svelte.ts";
  import { theme, toggleTheme } from "#lib/theme.svelte.ts";
  import BrandMark from "./BrandMark.svelte";

  let { children }: { children: Snippet } = $props();

  const tabs = [
    { href: "/", label: "Agent", match: (path: string) => path === "/" || path.startsWith("/runs") },
    { href: "/usage", label: "Usage", match: (path: string) => path.startsWith("/usage") },
  ];
</script>

<header class="sticky top-0 z-10 border-b border-line bg-canvas/85 backdrop-blur">
  <div class="mx-auto flex h-13 max-w-5xl items-center gap-6 px-5">
    <a href="/" class="flex items-center gap-2 font-medium text-ink">
      <BrandMark />
      {APP_NAME}
    </a>
    <nav class="flex gap-1">
      {#each tabs as tab (tab.href)}
        {@const current = tab.match(page.url.pathname)}
        <a
          href={tab.href}
          aria-current={current ? "page" : undefined}
          class="rounded-md px-2.5 py-1 font-medium transition-colors {current
            ? 'bg-surface-3 text-ink'
            : 'text-muted hover:text-ink'}"
        >
          {tab.label}
        </a>
      {/each}
    </nav>
    <div class="ml-auto flex items-center gap-1">
      <button type="button" class="btn btn-ghost" onclick={toggleTheme}>
        {theme.current === "dark" ? "Light mode" : "Dark mode"}
      </button>
      <button type="button" class="btn btn-ghost" onclick={signOut}>Sign out</button>
    </div>
  </div>
</header>

<main class="mx-auto max-w-5xl px-5 py-8">
  {@render children()}
</main>
