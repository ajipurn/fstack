// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { UsageRow, UsageSummary } from "../../lib/types";
import { lastDays, toDayRange } from "./usage";
import { UsagePage } from "./UsagePage";

const api = vi.hoisted(() => ({ asked: [] as string[], summary: null as unknown }));
vi.mock("../../lib/api", async (original) => ({
  ...(await original<typeof import("../../lib/api")>()),
  get: async (path: string) => {
    api.asked.push(path);
    if (path === "/providers") return [{ id: "p-anthropic", name: "Anthropic", kind: "anthropic", base_url: "", enabled: true, models: [] }];
    return path.startsWith("/usage/summary?") ? api.summary : [];
  },
  getPage: async (path: string) => {
    api.asked.push(path);
    return { items: [], total: 0 };
  },
}));
vi.mock("../../lib/sound", () => ({ play: () => {} }));

const usage = (calls: number, cost_usd: number, errors = 0): UsageRow => ({
  calls,
  cost_usd,
  errors,
  tokens: calls * 400,
  avg_latency_ms: 80,
  audio_seconds: 0,
  characters: 0,
});
const month = toDayRange(lastDays(30));
api.summary = {
  days: 30,
  since: `${month.start}T00:00:00.000+00:00`,
  provider_id: null,
  capability: null,
  totals: {
    calls: 9,
    errors: 1,
    error_rate: 1 / 9,
    input_tokens: 3000,
    output_tokens: 600,
    cache_read_tokens: 0,
    audio_seconds: 0,
    characters: 0,
    cost_usd: 3,
    unpriced_calls: 3,
    p50_latency_ms: 80,
    p95_latency_ms: 90,
  },
  by_day: [{ day: month.end, ...usage(9, 3, 1) }],
  by_model: [
    { provider_name: "Anthropic", model: "claude-x", ...usage(3, 2) },
    { provider_name: "OpenAI", model: "gpt-a", ...usage(3, 1, 1) },
    { provider_name: "OpenAI", model: "gpt-unpriced", ...usage(3, 0) },
  ],
  by_provider: [
    { provider_id: "p-anthropic", provider_name: "Anthropic", ...usage(3, 2) },
    { provider_id: "p-openai", provider_name: "OpenAI", ...usage(6, 1, 1) },
  ],
  by_prompt: [],
  by_capability: [],
} satisfies UsageSummary;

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
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const asked = (prefix: string) => api.asked.filter((path) => path.startsWith(prefix));
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === name)!;
const tabs = () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
const tab = (label: string) => tabs().find((t) => t.textContent?.startsWith(label))!;
const breakdownRows = () => [...host.querySelectorAll('[aria-label^="Requests by"] tbody tr[data-key]')];
// A cell's text without its logo's (a provider's initial is drawn as SVG text).
const breakdown = () =>
  breakdownRows().map((tr) =>
    [...tr.querySelectorAll("td")].map((td) => {
      const cell = td.cloneNode(true) as HTMLElement;
      cell.querySelectorAll("svg").forEach((svg) => svg.remove());
      return cell.textContent?.trim();
    }),
  );
const marks = () => breakdownRows().map((tr) => tr.querySelector("svg")?.getAttribute("data-mark") ?? tr.querySelector("svg text")?.textContent);
const key = (target: HTMLElement, name: string) => act(async () => target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })));

async function render() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <UsagePage />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await settle();
}

it("asks for the last 30 days, and lists the requests made on them", async () => {
  await render();
  expect(asked("/usage/summary?")).toEqual([`/usage/summary?start=${month.start}&end=${month.end}`]);
  expect(asked("/usage/calls?")).toEqual([`/usage/calls?limit=25&since=${month.start}&until=${month.end}&offset=0`]);
});

it("shows the range's figures as tiles, each the tab of one chart", async () => {
  await render();
  const tiles = [
    ["Requests", "9", "11% errors"],
    ["Tokens", "3,600", "3,000 in · 600 out"],
    ["Spend", "$3.00", "3 unpriced"],
    ["Latency p95", "90ms", "p50 80ms"],
  ];
  expect(tabs()).toHaveLength(tiles.length);
  tabs().forEach((t, i) => {
    const [label, value, hint] = tiles[i];
    expect(t.textContent).toMatch(new RegExp(`^${label}.*${value.replace("$", "\\$")}.*${hint}$`));
  });
  expect(tab("Requests").getAttribute("aria-selected")).toBe("true");
  expect(host.querySelector('[role="tabpanel"]')!.textContent).toContain("Requests, by day");

  await act(async () => tab("Spend").click());
  const panel = host.querySelector('[role="tabpanel"]')!;
  expect(panel.textContent).toContain("Spend at the catalog's prices, by day");
  expect(panel.textContent).toContain("3 requests have no price, so Spend leaves them out.");
  expect(panel.querySelector("a")!.getAttribute("href")).toBe("/configure/models");

  // Arrow keys move along the tiles, and wrap.
  await key(tab("Spend"), "ArrowRight");
  expect(tab("Latency").getAttribute("aria-selected")).toBe("true");
  await key(tab("Latency"), "ArrowRight");
  expect(tab("Requests").getAttribute("aria-selected")).toBe("true");
  await key(tab("Requests"), "End");
  expect(tab("Latency").getAttribute("aria-selected")).toBe("true");
});

it("breaks the requests down by model, then by provider", async () => {
  await render();
  expect(breakdown()).toEqual([
    ["claude-xAnthropic", "3", "0", "1,200", "$2.00", "80ms"],
    ["gpt-aOpenAI", "3", "1 · 33%", "1,200", "$1.00", "80ms"],
    ["gpt-unpricedOpenAI", "3", "0", "1,200", "$0.00", "80ms"],
  ]);
  // Each model wears its maker's logo.
  expect(marks()).toEqual(["claude", "openai", "openai"]);
  await act(async () => button("Provider").click());
  expect(breakdown().map((row) => row.slice(0, 3))).toEqual([
    ["Anthropic", "3", "0"],
    ["OpenAI", "6", "1 · 17%"],
  ]);
  // A provider there is now wears its platform's logo; one deleted since, its initial.
  expect(marks()).toEqual(["anthropic", "O"]);
});

it("moves the figures, the breakdown and the requests to the range picked", async () => {
  await render();
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
  expect(trigger.getAttribute("aria-label")).toMatch(/^Range: /);
  await act(async () => trigger.click());
  await act(async () => button("Last 7 days").click());
  await act(async () => button("Apply").click());
  await settle();
  const week = toDayRange(lastDays(7));
  expect(asked("/usage/summary?").at(-1)).toBe(`/usage/summary?start=${week.start}&end=${week.end}`);
  expect(asked("/usage/calls?").at(-1)).toBe(`/usage/calls?limit=25&since=${week.start}&until=${week.end}&offset=0`);
});
