// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { UsageSummary } from "../../lib/types";
import { lastDays, toDayRange } from "./usage";
import { UsagePage } from "./UsagePage";

const api = vi.hoisted(() => ({ asked: [] as string[], summary: null as unknown }));
vi.mock("../../lib/api", async (original) => ({
  ...(await original<typeof import("../../lib/api")>()),
  get: async (path: string) => {
    api.asked.push(path);
    return path.startsWith("/usage/summary?") ? api.summary : [];
  },
}));
vi.mock("../../lib/sound", () => ({ cues: {}, play: () => {} }));

const row = (provider_name: string, model: string, cost_usd: number) => ({
  provider_name,
  model,
  cost_usd,
  calls: 3,
  tokens: 1200,
  errors: 0,
  avg_latency_ms: 80,
});
const totals = { calls: 9, errors: 0, error_rate: 0, input_tokens: 3000, output_tokens: 600, cache_read_tokens: 0 };
api.summary = {
  days: 30,
  since: "2026-11-11T00:00:00.000+00:00",
  provider_id: null,
  capability: null,
  totals: { ...totals, audio_seconds: 0, characters: 0, cost_usd: 3, unpriced_calls: 3, p50_latency_ms: 80, p95_latency_ms: 90 },
  by_day: [],
  by_model: [row("OpenAI", "gpt-a", 1), row("Anthropic", "claude-x", 2), row("OpenAI", "gpt-unpriced", 0)],
  by_prompt: [],
  by_capability: [],
} satisfies UsageSummary;

// Browsers mark a cancelled animation's `finished` rejection as handled; happy-dom doesn't, and pui cancels many.
const animate = Element.prototype.animate;
Element.prototype.animate = function (...args) {
  const animation = animate.apply(this, args);
  animation.finished.catch(() => {});
  return animation;
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  api.asked.length = 0;
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)!;
const summaries = () => api.asked.filter((path) => path.startsWith("/usage/summary?"));

it("asks for the picked range and draws its spend by provider, then model", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <UsagePage />
      </QueryClientProvider>,
    ),
  );
  await settle();

  const month = toDayRange(lastDays(30));
  expect(summaries()).toEqual([`/usage/summary?start=${month.start}&end=${month.end}`]);
  const spend = host.querySelector('figure[aria-label="Spend by provider and model"]')!;
  const cells = [...spend.querySelectorAll("table tbody tr")].map((tr) => [...tr.children].map((c) => c.textContent));
  expect(cells).toEqual([
    ["Anthropic", "$2.00", "66.7%"],
    ["Anthropic / claude-x", "$2.00", "100%"],
    ["OpenAI", "$1.00", "33.3%"],
    ["OpenAI / gpt-a", "$1.00", "100%"],
  ]);
  expect(host.textContent).toContain("gpt-unpriced");

  const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
  expect(trigger.getAttribute("aria-label")).toMatch(/^Range: /);
  await act(async () => trigger.click());
  await act(async () => button("Last 7 days").click());
  await act(async () => button("Apply").click());
  await settle();

  const week = toDayRange(lastDays(7));
  expect(summaries().at(-1)).toBe(`/usage/summary?start=${week.start}&end=${week.end}`);
});
