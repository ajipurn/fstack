// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { UsageRow, UsageSummary } from "../../lib/types";
import { SERIES_DAYS } from "./metrics";
import { lastDays, toDayRange } from "./usage";
import { UsagePage } from "./UsagePage";

const api = vi.hoisted(() => ({ asked: [] as string[], summary: null as unknown }));
vi.mock("../../lib/api", async (original) => ({
  ...(await original<typeof import("../../lib/api")>()),
  get: async (path: string) => {
    api.asked.push(path);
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
const series = toDayRange(lastDays(SERIES_DAYS));
api.summary = {
  days: SERIES_DAYS,
  since: `${series.start}T00:00:00.000+00:00`,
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
  by_day: Array.from({ length: SERIES_DAYS }, (_, n) => ({ day: `day-${n}`, ...usage(n === SERIES_DAYS - 1 ? 9 : 0, 0) })),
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
// The series end on today, as the summary's would.
(api.summary as UsageSummary).by_day.at(-1)!.day = series.end;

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
const breakdown = () =>
  [...host.querySelectorAll('[aria-label^="Requests by"] tbody tr[data-key]')].map((tr) =>
    [...tr.querySelectorAll("td")].map((td) => td.textContent?.trim()),
  );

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

it("asks for the month and the series behind it, and lists the month's requests", async () => {
  await render();
  const month = toDayRange(lastDays(30));
  expect(asked("/usage/summary?")).toEqual(
    expect.arrayContaining([`/usage/summary?start=${series.start}&end=${series.end}`, `/usage/summary?start=${month.start}&end=${month.end}`]),
  );
  expect(asked("/usage/calls?")).toEqual([`/usage/calls?limit=25&since=${month.start}&offset=0`]);
  const cards = [...host.querySelectorAll("button")].map((b) => b.textContent ?? "").filter((t) => t.includes("over 30 days"));
  expect(cards.map((t) => t.match(/^[A-Za-z ]+/)?.[0])).toEqual(["Spend", "Requests", "Tokens", "Error rate", "Avg latency"]);
  expect(host.textContent).toContain("p95 90ms over 30 days");
});

it("breaks the requests down by model, then by provider", async () => {
  await render();
  expect(breakdown()).toEqual([
    ["claude-xAnthropic", "3", "0", "1,200", "$2.00", "80ms"],
    ["gpt-aOpenAI", "3", "1 · 33%", "1,200", "$1.00", "80ms"],
    ["gpt-unpricedOpenAI", "3", "0", "1,200", "$0.00", "80ms"],
  ]);
  const byProvider = [...host.querySelectorAll<HTMLElement>('[role="radio"], button')].find((el) => el.textContent?.trim() === "Provider")!;
  await act(async () => byProvider.click());
  expect(breakdown().map((row) => row.slice(0, 3))).toEqual([
    ["Anthropic", "3", "0"],
    ["OpenAI", "6", "1 · 17%"],
  ]);
});

it("says how many requests are unpriced and where to price them", async () => {
  await render();
  const link = [...host.querySelectorAll("a")].find((a) => a.textContent === "Add prices")!;
  expect(link.getAttribute("href")).toBe("/configure/models");
  expect(link.parentElement!.textContent).toContain("3 unpriced");
});

const pick = (label: string) => [...host.querySelectorAll<HTMLElement>("button")].find((el) => el.textContent?.trim() === label)!;

it("moves the figures, the breakdown and the log to the window picked in the header", async () => {
  await render();
  await act(async () => pick("7D").click());
  await settle();
  const days = toDayRange(lastDays(7));
  expect(asked("/usage/summary?").at(-1)).toBe(`/usage/summary?start=${days.start}&end=${days.end}`);
  expect(asked("/usage/calls?").at(-1)).toBe(`/usage/calls?limit=25&since=${days.start}&offset=0`);
  expect(host.textContent).toContain("Last 7 days");
  expect(host.textContent).toContain("over 7 days");
});

it("keeps the header's window and the chart's in step", async () => {
  await render();
  await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Spend"))!.click());
  await settle();
  const [header, chart] = [...host.querySelectorAll<HTMLElement>("button")].filter((el) => el.textContent?.trim() === "90D");
  await act(async () => chart.click());
  await settle();
  expect(header.getAttribute("aria-checked") ?? header.getAttribute("aria-pressed") ?? header.dataset.state).toMatch(/true|on|active|checked/);
  const days = toDayRange(lastDays(90));
  expect(asked("/usage/calls?").at(-1)).toBe(`/usage/calls?limit=25&since=${days.start}&offset=0`);
});
