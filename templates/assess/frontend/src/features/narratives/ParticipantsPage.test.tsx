// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query";
import { ParticipantsPage } from "./ParticipantsPage";
import { writeReviewer } from "./reviewer";
import type { Coverage, NarrativeBrief, Participant, Summaries } from "./types";

vi.mock("../../lib/sound", () => ({ cues: {}, play: () => {} }));
vi.mock("../../ui/Morph", () => ({ Morph: ({ children }: { children: string | number }) => String(children) }));

const LEVEL = "Operations Lead";
const full: Coverage = { competencies: { rated: 3, total: 3, missing: [] }, key_actions: { marked: 8, total: 8, missing: [] } };
const person = (id: string, ref: string, name: string, coverage: Coverage = full): Participant => ({
  id,
  ref,
  email: `${ref.toLowerCase()}@example.com`,
  name,
  level: LEVEL,
  input_digest: "d",
  revision: 1,
  created_by: "example",
  created_at: "2026-12-01T09:00:00Z",
  updated_at: "2026-12-01T09:00:00Z",
  coverage,
  ratings_import: { id: "i1", source_file: "ratings.xlsx", imported_by: "Jordan Lee", imported_at: "2026-12-01T09:30:00Z" },
});
const brief = (patch: Partial<NarrativeBrief>): NarrativeBrief => ({
  id: "n",
  participant_id: "p",
  status: "draft",
  source_digest: "s",
  revision: 1,
  created_at: "2026-12-01T10:00:00Z",
  approved_at: null,
  approved_by: null,
  stale: false,
  inputs_changed: false,
  ...patch,
});

const PARTICIPANTS = [
  person("p1", "P-001", "Avery Stone"),
  person("p2", "P-002", "Blake Moss"),
  person("p3", "P-003", "Casey Hart", { competencies: { rated: 0, total: 3, missing: ["PLAN", "TEAM", "SOLVE"] }, key_actions: { marked: 0, total: 8, missing: [] } }),
];
const approved = brief({ id: "n1", participant_id: "p1", status: "approved" });
const SUMMARIES: Summaries = {
  p1: { skip: null, calls: 8, latest: approved, approved, active_run: null },
  p2: { skip: null, calls: 7, latest: brief({ id: "n2", participant_id: "p2", stale: true }), approved: null, active_run: null },
  p3: { skip: "None of their competencies is rated yet.", calls: 0, latest: null, approved: null, active_run: null },
};
const PROMPTS = ["strengths", "development", "advice", "competency_summary", "executive_summary"].map((section) => ({
  key: `narrative_${section}`,
  active_version_id: "v1",
}));

let host: HTMLDivElement;
let root: Root;
let calls: { method: string; url: string; body: unknown }[];
let levels: string[];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls = [];
  levels = [LEVEL];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      calls.push({ method, url, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
      const path = url.split("?")[0];
      if (path === "/api/narratives/library") {
        return Response.json({
          levels: levels.map((level) => ({ level, competencies: [], counts: { competencies: 3, key_actions: 8, items: 27 }, without_activity: [] })),
          rating_levels: [],
        });
      }
      if (path === "/api/narratives/participants") return Response.json(PARTICIPANTS);
      if (path === "/api/narratives/summaries") return Response.json(SUMMARIES);
      if (path === "/api/narratives/runs" && method === "POST") {
        return Response.json({ id: "r9", counts: { queued: 1, succeeded: 0, failed: 0, skipped: 0 }, participants: [] }, { status: 202 });
      }
      if (path === "/api/prompts") return Response.json(PROMPTS);
      if (path === "/api/providers") return Response.json([{ id: "prov1", name: "Fake", enabled: true, models: [] }]);
      if (path === "/api/health") return Response.json({ status: "ok", worker: { online: false, workers: 0, queued: 0, running: 0 } });
      return Response.json([]);
    }),
  );
  writeReviewer("Jordan Lee");
  localStorage.setItem("fstack-starter:narratives:generate", JSON.stringify({ provider_id: "prov1", model: "fake-model", concurrency: "2" }));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  queryClient.clear();
  writeReviewer("");
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function show(ready: () => void) {
  const router = createMemoryRouter(
    [
      { path: "/participants", element: <ParticipantsPage /> },
      { path: "/participants/:id", element: <p>Narrative</p> },
    ],
    { initialEntries: ["/participants"] },
  );
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  );
  await act(async () => {
    await vi.waitFor(ready);
  });
}

const rowRefs = () => [...host.querySelectorAll("tbody tr[data-key]")].map((row) => row.getAttribute("data-key"));
const buttonNamed = (name: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === name);

describe("ParticipantsPage", () => {
  it("shows each participant's coverage and narrative status, filtered by status", async () => {
    await show(() => expect(rowRefs()).toEqual(["p1", "p2", "p3"]));
    const text = host.textContent ?? "";
    expect(text).toContain("3/3 rated · 8/8 marked");
    expect(text).toContain("No ratings");
    expect(text).toContain("In report");
    expect(text).toContain("Draft · stale");
    expect(text).toContain("Can't generate");
    const filters = [...host.querySelectorAll('[aria-label="Narrative status"] button')].map((b) => b.textContent);
    expect(filters).toEqual(["All 3", "Not generated 0", "Draft 1", "In report 1", "Stale 1", "Can't generate 1"]);

    await act(async () => buttonNamed("Stale 1", host)!.click());
    expect(rowRefs()).toEqual(["p2"]);
  });

  it("generates the ticked participants a run can write, with the reviewer and the saved model", async () => {
    await show(() => expect(rowRefs()).toHaveLength(3));
    const tick = (id: string) => host.querySelector<HTMLInputElement>(`tr[data-key="${id}"] input[type="checkbox"]`)!.click();
    await act(async () => tick("p2"));
    await act(async () => tick("p3"));
    const bar = document.querySelector('[aria-label="Selected participants"]')!;
    expect(bar.textContent).toContain("2 selected");
    await act(async () => buttonNamed("Generate 1 of 2", bar)!.click());

    const dialog = document.querySelector('[role="dialog"]')!;
    await act(async () => {
      await vi.waitFor(() => expect(dialog.textContent).toContain("All five section prompts have a published version."));
    });
    expect(dialog.textContent).toContain("Generate the narrative");
    expect(dialog.textContent).toContain("1 chosen participant is left out");
    expect(dialog.textContent).toContain("No worker is running");
    await act(async () => buttonNamed("Generate", dialog)!.click());
    await act(async () => {
      await vi.waitFor(() => expect(calls.find((call) => call.method === "POST")).toBeTruthy());
    });
    expect(calls.find((call) => call.method === "POST")).toEqual({
      method: "POST",
      url: "/api/narratives/runs",
      body: { level: LEVEL, participant_ids: ["p2"], provider_id: "prov1", model: "fake-model", concurrency: 2, reviewer: "Jordan Lee" },
    });
  });

  it("points to the library when there is none", async () => {
    levels = [];
    await show(() => expect(host.textContent).toContain("Import the narrative library first"));
    expect(host.querySelector('a[href="/configure/narrative-library"]')).toBeTruthy();
  });
});
