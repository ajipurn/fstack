// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query";
import { ParticipantsPage } from "./ParticipantsPage";
import { writeReviewer } from "./reviewer";
import type { Coverage, NarrativeBrief, Participant, RatingImport, Summaries } from "./types";

vi.mock("../../lib/sound", () => ({ cues: {}, play: () => {} }));
vi.mock("../../ui/Morph", () => ({ Morph: ({ children }: { children: string | number }) => String(children) }));
vi.mock(import("../../lib/download"), async (original) => ({ ...(await original()), saveBlob: vi.fn() }));

// Generous: these tests share the machine with every other suite.
const WAIT = { timeout: 5000 };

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
const IMPORTS: RatingImport[] = [
  {
    id: "i1",
    source_file: "ratings.xlsx",
    source_sha256: "0123456789abcdef",
    imported_by: "Jordan Lee",
    imported_at: "2026-12-01T09:30:00Z",
    participants: 2,
    summary: { matched: 2, unmatched_count: 1, unmatched: [{ row: 9, email: "nobody@example.com", ref: null }] },
  },
];
const PROMPTS = ["strengths", "development", "advice", "competency_summary", "executive_summary"].map((section) => ({
  key: `narrative_${section}`,
  active_version_id: "v1",
}));

let host: HTMLDivElement;
let root: Root;
let calls: { method: string; url: string; body: unknown; headers: Record<string, string> }[];
let levels: string[];
let participants: Participant[];
let summaries: () => Response;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls = [];
  levels = [LEVEL];
  participants = PARTICIPANTS;
  summaries = () => Response.json(SUMMARIES);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const headers = (init.headers ?? {}) as Record<string, string>;
      calls.push({ method, url, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined, headers });
      const path = url.split("?")[0];
      if (path === "/api/narratives/library") {
        return Response.json({
          levels: levels.map((level) => ({ level, competencies: [], counts: { competencies: 3, key_actions: 8, items: 27 }, without_activity: [] })),
          rating_levels: [],
        });
      }
      if (path === "/api/narratives/participants") return Response.json(participants);
      if (path === "/api/narratives/summaries") return summaries();
      if (path === "/api/narratives/ratings/imports") return Response.json(IMPORTS);
      if (path === "/api/narratives/ratings/imports/i1" && method === "DELETE") return Response.json({ id: "i1", participants: 2 });
      if (path === "/api/narratives/export") return new Response(new Blob(["[]"]), { headers: { "Content-Disposition": 'attachment; filename="n.json"' } });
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
  vi.restoreAllMocks();
  await act(() => root.unmount());
  host.remove();
  queryClient.clear();
  writeReviewer("");
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function show(ready: () => void, at = "/participants") {
  const router = createMemoryRouter(
    [
      { path: "/participants", element: <ParticipantsPage /> },
      { path: "/participants/:id", element: <p>Narrative</p> },
    ],
    { initialEntries: [at] },
  );
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  );
  await act(async () => {
    await vi.waitFor(ready, WAIT);
  });
}

async function until(check: () => void) {
  await act(async () => {
    await vi.waitFor(check, WAIT);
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
    await until(() => expect(dialog.textContent).toContain("All five section prompts have a published version."));
    expect(dialog.textContent).toContain("Generate the narrative");
    expect(dialog.textContent).toContain("1 chosen participant is left out");
    expect(dialog.textContent).toContain("No worker is running");
    await act(async () => buttonNamed("Generate", dialog)!.click());
    await until(() => expect(calls.find((call) => call.method === "POST")).toBeTruthy());
    expect(calls.find((call) => call.method === "POST")).toMatchObject({
      method: "POST",
      url: "/api/narratives/runs",
      body: { level: LEVEL, participant_ids: ["p2"], provider_id: "prov1", model: "fake-model", concurrency: 2, reviewer: "Jordan Lee" },
    });
  });

  it("sorts every page, not just the one shown", async () => {
    participants = Array.from({ length: 30 }, (_, i) => {
      const n = String(i + 1).padStart(3, "0");
      return person(`p${n}`, `P-${n}`, `Person ${n}`);
    });
    summaries = () => Response.json({});
    await show(() => expect(rowRefs()).toHaveLength(25));
    expect(rowRefs()[0]).toBe("p001");
    const header = () => [...host.querySelectorAll<HTMLElement>('[role="columnheader"]')].find((th) => th.textContent?.includes("Participant"))!;
    await act(async () => header().click());
    await act(async () => header().click());
    expect(header().getAttribute("aria-sort")).toBe("descending");
    expect(rowRefs().slice(0, 2)).toEqual(["p030", "p029"]);
    expect(rowRefs()).toHaveLength(25);
  });

  it("says when the narrative statuses can't be read, instead of calling everyone not generated", async () => {
    summaries = () => Response.json({ detail: "The database is down." }, { status: 500 });
    await show(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain("Can't read the narrative statuses"));
    expect(host.textContent).toContain("The database is down.");
    const filters = [...host.querySelectorAll('[aria-label="Narrative status"] button')].map((b) => b.textContent);
    expect(filters).toEqual(["All", "Not generated", "Draft", "In report", "Stale", "Can't generate"]);
    expect(host.textContent).not.toContain("Not generated0");
    expect([...host.querySelectorAll("tbody tr[data-key]")].every((row) => !row.textContent?.includes("Not generated"))).toBe(true);
  });

  it("downloads the latest drafts as JSON from the Download menu", async () => {
    await show(() => expect(rowRefs()).toHaveLength(3));
    await act(async () => buttonNamed("Download", host)!.click());
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes("Latest drafts (JSON)"))!;
    expect([...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent)).toEqual([
      "Approved narratives (XLSX)",
      "Approved narratives (JSON)",
      "Latest drafts (XLSX)",
      "Latest drafts (JSON)",
    ]);
    await act(async () => item.click());
    await until(() => expect(calls.find((call) => call.url === "/api/narratives/export")).toBeTruthy());
    expect(calls.find((call) => call.url === "/api/narratives/export")!.body).toEqual({ level: LEVEL, version: "latest", format: "json" });
  });

  it("lists the ratings imports, shows a past import's unmatched rows and deletes one with the reviewer", async () => {
    await show(() => expect(host.textContent).toContain("ratings.xlsx"), "/participants?tab=imports");
    await until(() => expect(buttonNamed("1 unmatched", host)).toBeTruthy());
    await act(async () => buttonNamed("1 unmatched", host)!.click());
    const rows = document.querySelector('[role="dialog"] [aria-label="Rows that match no participant"]')!;
    expect(rows.textContent).toContain("nobody@example.com");
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("1 row matches no participant");
    await act(async () => buttonNamed("Close", document.querySelector('[role="dialog"]')!)?.click());

    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Delete ratings.xlsx"]')!.click());
    const confirm = document.querySelector('[role="alertdialog"]')!;
    expect(confirm.textContent).toContain("The ratings and marks of 2 participants come from it");
    await act(async () => buttonNamed("Delete", confirm)!.click());
    await until(() => expect(calls.find((call) => call.method === "DELETE")).toBeTruthy());
    const sent = calls.find((call) => call.method === "DELETE")!;
    expect(sent.url).toBe("/api/narratives/ratings/imports/i1");
    expect(sent.headers["X-Reviewer"]).toBe("Jordan%20Lee");
  });

  it("points to the library when there is none", async () => {
    levels = [];
    await show(() => expect(host.textContent).toContain("Import the narrative library first"));
    expect(host.querySelector('a[href="/configure/narrative-library"]')).toBeTruthy();
  });
});
