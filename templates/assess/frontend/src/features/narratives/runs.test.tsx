// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query";
import { RunDrawer } from "./runs";
import type { RunDetail } from "./types";

vi.mock("../../lib/sound", () => ({ cues: {}, play: () => {} }));
vi.mock("../../ui/Morph", () => ({ Morph: ({ children }: { children: string | number }) => String(children) }));

const WAIT = { timeout: 5000 };
const run = (patch: Partial<RunDetail>): RunDetail => ({
  id: "r1",
  job_id: "j1",
  level: "Operations Lead",
  provider_id: "prov1",
  provider: "Fake",
  model: "fake-model",
  prompts: { strengths: { key: "narrative_strengths", version_id: "v1", version: 2, digest: "d" } },
  ranking_rule: "ranking@1",
  selection_rule: "selection@1",
  language: "en",
  concurrency: 4,
  created_by: "Jordan Lee",
  created_at: "2026-12-01T10:00:00Z",
  status: "failed",
  error: "1 of 3 participants failed: Retry runs only those.",
  progress: { done: 3, total: 3, message: "1 written, 1 failed, 1 skipped" },
  started_at: "2026-12-01T10:00:05Z",
  finished_at: "2026-12-01T10:01:00Z",
  stopping: false,
  counts: { queued: 0, succeeded: 1, failed: 1, skipped: 1 },
  usage: {
    calls: 9,
    errors: 1,
    retried: 0,
    input_tokens: 9000,
    output_tokens: 1200,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
    tokens: 10200,
    unpriced_calls: 0,
    cost_usd: 0.01234,
  },
  participants: [
    { participant_id: "p1", ref: "P-001", name: "Avery Stone", status: "succeeded", reason: null, narrative_id: "n1", finished_at: "2026-12-01T10:00:40Z" },
    { participant_id: "p2", ref: "P-002", name: "Blake Moss", status: "failed", reason: "The model returned no paragraph.", narrative_id: null, finished_at: "2026-12-01T10:00:50Z" },
    { participant_id: "p3", ref: "P-003", name: "Casey Hart", status: "skipped", reason: "None of their competencies is rated yet.", narrative_id: null, finished_at: null },
  ],
  ...patch,
});

let host: HTMLDivElement;
let root: Root;
let calls: { method: string; url: string; body: unknown }[];
let current: RunDetail;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls = [];
  current = run({});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      calls.push({ method, url, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
      if (url === "/api/narratives/runs/r1/retry") return Response.json(run({ status: "queued", counts: { queued: 1, succeeded: 1, failed: 0, skipped: 1 } }), { status: 202 });
      if (url === "/api/narratives/runs/r1/cancel") return Response.json(run({ status: "cancelled" }));
      if (url === "/api/narratives/runs/r1") return Response.json(current);
      return Response.json([]);
    }),
  );
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  queryClient.clear();
  vi.unstubAllGlobals();
});

async function show() {
  const as = (action: (reviewer: string) => void) => action("Jordan Lee");
  const router = createMemoryRouter([{ path: "/", element: <RunDrawer id="r1" onClose={() => {}} as={as} /> }]);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  );
  await act(async () => {
    await vi.waitFor(() => expect(document.querySelector('[aria-label="The run\'s participants"]')).toBeTruthy(), WAIT);
  });
  return document.querySelector('[role="dialog"]')!;
}

const buttonNamed = (name: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === name);

describe("RunDrawer", () => {
  it("lists each participant's status and reason, and what the run's calls cost", async () => {
    const drawer = await show();
    const table = drawer.querySelector('[aria-label="The run\'s participants"]')!;
    const rows = [...table.querySelectorAll("tbody tr")].map((tr) => [...tr.querySelectorAll("td, th")].map((cell) => cell.textContent));
    expect(rows).toEqual([
      ["Avery Stone P-001", "succeeded", ""],
      ["Blake Moss P-002", "failed", "The model returned no paragraph."],
      ["Casey Hart P-003", "skipped", "None of their competencies is rated yet."],
    ]);
    expect(drawer.textContent).toContain("Cost$0.0123"); // the job's calls (calls.by_job)
    expect(drawer.textContent).toContain("9 · 1 errors · 10.2K tokens");
    expect(drawer.textContent).toContain("narrative_strengths v2");
  });

  it("retries the failed participants with the reviewer", async () => {
    const drawer = await show();
    await act(async () => buttonNamed("Retry 1", drawer)!.click());
    await act(async () => {
      await vi.waitFor(() => expect(calls.some((call) => call.method === "POST")).toBe(true), WAIT);
    });
    expect(calls.filter((call) => call.method === "POST")).toEqual([{ method: "POST", url: "/api/narratives/runs/r1/retry", body: { reviewer: "Jordan Lee" } }]);
  });

  it("cancels a running run with the reviewer", async () => {
    current = run({ status: "running", error: null, finished_at: null, counts: { queued: 2, succeeded: 1, failed: 0, skipped: 0 } });
    const drawer = await show();
    expect(buttonNamed("Retry 2", drawer)).toBeUndefined();
    await act(async () => buttonNamed("Cancel", drawer)!.click());
    await act(async () => {
      await vi.waitFor(() => expect(calls.some((call) => call.method === "POST")).toBe(true), WAIT);
    });
    expect(calls.filter((call) => call.method === "POST")).toEqual([{ method: "POST", url: "/api/narratives/runs/r1/cancel", body: { reviewer: "Jordan Lee" } }]);
  });
});
