// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notify } from "../../lib/notify";
import { queryClient } from "../../lib/query";
import { NarrativePage } from "./NarrativePage";
import { writeReviewer } from "./reviewer";
import type { Narrative, NarrativeView, Paragraph, RankRow } from "./types";

vi.mock("../../lib/sound", () => ({ cues: {}, play: () => {} }));
vi.mock("../../ui/Morph", () => ({ Morph: ({ children }: { children: string | number }) => String(children) }));

// Generous: these tests share the machine with every other suite.
const WAIT = { timeout: 5000 };

const rank = (code: string, name: string, patch: Partial<RankRow>): RankRow => ({
  code,
  name,
  sort_order: 1,
  rating: 3,
  rating_label: "Solid",
  plus: 0,
  slash: 0,
  minus: 0,
  unmarked: 0,
  mean_score: null,
  role: null,
  slot: null,
  strength_candidate: false,
  development_candidate: false,
  decided_by: null,
  ...patch,
});

const paragraph = (patch: Partial<Paragraph>): Paragraph => ({
  section: "strengths",
  slot: 1,
  title: "Strengths",
  competency_code: "PLAN",
  competency_name: "Planning the Work",
  text: "They plan ahead.",
  paragraph: "They plan ahead.",
  edited: null,
  edited_by: null,
  edited_at: null,
  prompt_key: "narrative_strengths",
  prompt_version: 1,
  prompt_digest: "pd",
  payload_digest: "a",
  library_digest: "l",
  calls: 1,
  points: [{ point_no: 1, mark: "+", list: "strengths", item_no: 2, text: "Sets clear priorities.", key_actions: [{ code: "PLAN-1", activity: "setting priorities" }] }],
  stale: false,
  ...patch,
});

const LATEST: Narrative = {
  id: "n1",
  run_id: "r1",
  participant_id: "p1",
  level: "Operations Lead",
  status: "draft",
  source_digest: "s-old",
  ranking_rule: "ranking@1",
  selection_rule: "selection@1",
  language: "en",
  revision: 3,
  created_at: "2026-12-01T10:00:00Z",
  approved_at: null,
  approved_by: null,
  provider: "Fake",
  model: "fake-model",
  created_by: "Jordan Lee",
  inputs_changed: true,
  stale: true,
  paragraphs: [
    paragraph({ stale: true }),
    paragraph({
      section: "executive_summary",
      title: "Executive summary",
      competency_code: null,
      competency_name: null,
      text: "First part.\n\nSecond part.\n\nThird part.",
      paragraph: "First part.\n\nSecond part.\n\nThird part.",
      prompt_key: "narrative_executive_summary",
      points: [],
    }),
  ],
};

const VIEW: NarrativeView = {
  participant: { id: "p1", ref: "P-001", name: "Avery Stone", level: "Operations Lead", revision: 2 },
  level: "Operations Lead",
  language: "en",
  rules: { ranking: "ranking@1", selection: "selection@1" },
  skip: null,
  active_runs: [],
  last_problem: null,
  ranking: {
    rule: "ranking@1",
    strengths: ["PLAN"],
    developments: ["SOLVE"],
    order: [
      rank("PLAN", "Planning the Work", { rating: 4, rating_label: "Strong", plus: 2, role: "strength", slot: 1, strength_candidate: true, decided_by: "rating" }),
      rank("TEAM", "Working with the Team", { rating: null, rating_label: "not rated" }),
      rank("SOLVE", "Solving Problems", { rating: 2, rating_label: "Developing", minus: 1, role: "development", slot: 1, development_candidate: true }),
    ],
    issues: ["strengths_short", "unrated"],
  },
  category: { score: 3, label: "Solid", interpretation: "Shows it as expected.", mean: 3 },
  sections: [
    {
      section: "strengths",
      title: "Strengths",
      slot: 1,
      competency_code: "PLAN",
      competency_name: "Planning the Work",
      key_actions: [{ code: "PLAN-1", name: "Sets priorities", mark: "+", score: null, activity: "setting priorities", activity_fallback: false }],
      offered: { strengths: 3 },
      digest: "b",
    },
    {
      section: "development",
      title: "Development areas",
      slot: 1,
      competency_code: "SOLVE",
      competency_name: "Solving Problems",
      key_actions: [{ code: "SOLVE-2", name: "Checks the fix", mark: "-", score: null, activity: "Checks the fix", activity_fallback: true }],
      offered: { development: 3, strengths: 3 },
      digest: "c",
    },
    { section: "executive_summary", title: "Executive summary", slot: 1, competency_code: null, competency_name: null, key_actions: [], offered: {}, digest: "e" },
  ],
  skipped: [],
  issues: ["strengths_short", "activity_fallback:SOLVE-2"],
  calls: 3,
  source_digest: "s-new",
  narratives: { latest: LATEST, approved: null },
};

const PAYLOADS = {
  participant_id: "p1",
  level: "Operations Lead",
  language: "en",
  skip: null,
  paragraphs: [
    {
      section: "strengths",
      title: "Strengths",
      slot: 1,
      competency_code: "PLAN",
      payload: { section: "strengths", language: "English", competency: { name: "Planning the Work" } },
      digest: "b0123456789",
    },
  ],
};

let host: HTMLDivElement;
let root: Root;
let calls: { method: string; url: string; body: unknown }[];
let view: NarrativeView;
let edit: () => Response;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls = [];
  view = VIEW;
  edit = () => Response.json({ id: "n1", revision: 4 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      calls.push({ method, url, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
      if (url === "/api/narratives/participants/p1/narrative") return Response.json(view);
      if (url === "/api/narratives/participants/p1/preview") return Response.json(PAYLOADS);
      if (url === "/api/narratives/settings") return Response.json({ language: "en", languages: [{ code: "en", name: "English" }] });
      if (url === "/api/narratives/narratives/n1/approval") return Response.json({ id: "n1", status: "approved", revision: 4 });
      if (url.startsWith("/api/narratives/narratives/n1/paragraphs/")) return edit();
      if (url.startsWith("/api/narratives/runs/")) return Response.json({ id: "r1", counts: { queued: 0, succeeded: 0, failed: 0, skipped: 0 } });
      return Response.json([]);
    }),
  );
  writeReviewer("Jordan Lee");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await act(() => root.unmount());
  host.remove();
  queryClient.clear();
  writeReviewer("");
  vi.unstubAllGlobals();
});

async function show() {
  const router = createMemoryRouter(
    [
      { path: "/participants/:id", element: <NarrativePage /> },
      { path: "/participants", element: <p>Board</p> },
    ],
    { initialEntries: ["/participants/p1"] },
  );
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  );
  await until(() => expect(host.querySelector("h1")?.textContent).toBe("Avery Stone"));
}

async function until(check: () => void) {
  await act(async () => {
    await vi.waitFor(check, WAIT);
  });
}

const puts = () => calls.filter((call) => call.method === "PUT");
const textarea = () => document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!;
function typeInto(input: HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const buttonNamed = (name: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === name);

describe("NarrativePage", () => {
  it("lays out every section with what was written, what is planned and what changed", async () => {
    await show();
    const headings = [...host.querySelectorAll("article h2")].map((h) => h.textContent);
    expect(headings).toEqual(["Strengths", "Development areas", "Development advice", "Competency summary", "Executive summary"]);
    expect(host.textContent).toContain("They plan ahead.");
    expect(host.textContent).toContain("inputs changed");
    expect(host.textContent).toContain("Not generated yet.");
    expect(host.textContent).toContain("Nothing planned for this section.");
    const summary = host.querySelector('[aria-labelledby="section-executive_summary"]')!;
    expect([...summary.querySelectorAll("p")].map((p) => p.textContent)).toEqual(["First part.", "Second part.", "Third part."]);
    expect(host.textContent).toContain("Written from 1 library item");
    expect(host.textContent).toContain("SOLVE-2 has no activity phrase");
    expect(host.textContent).toContain("Strength 1");
    expect(host.textContent).toContain("Development 1");
  });

  it("asks before approving a stale narrative, then sends the acknowledgement with the reviewer", async () => {
    await show();
    await act(async () => buttonNamed("Approve for the report", host)!.click());
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
    const confirm = document.querySelector('[role="alertdialog"]')!;
    expect(confirm.textContent).toContain("Approve a narrative whose inputs changed?");
    await act(async () => buttonNamed("Approve anyway", confirm)!.click());
    await until(() => expect(calls.find((call) => call.method === "PUT")).toBeTruthy());
    expect(calls.find((call) => call.method === "PUT")).toEqual({
      method: "PUT",
      url: "/api/narratives/narratives/n1/approval",
      body: { approved: true, revision: 3, acknowledge_stale: true, reviewer: "Jordan Lee" },
    });
  });

  it("explains the competency selection", async () => {
    await show();
    await act(async () => buttonNamed("All 3 competencies and why", host)!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    const rows = [...dialog.querySelectorAll("tbody tr")].map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent));
    expect(rows[0]).toEqual(["Planning the Work PLAN", "Strong", "2+0/0-", "—", "strengths", "Strength 1", "rating"]);
    expect(rows[1][1]).toBe("not rated");
    expect(rows[2][5]).toBe("Development 1");
  });

  it("edits a paragraph with the narrative's revision, and restores the generated text", async () => {
    view = {
      ...VIEW,
      narratives: { latest: { ...LATEST, paragraphs: [paragraph({ text: "They plan well.", edited: "They plan well.", edited_by: "Sam" }), LATEST.paragraphs[1]] }, approved: null },
    };
    await show();
    expect(host.textContent).toContain("edited by Sam");
    const strengths = host.querySelector('[aria-labelledby="section-strengths"]')!;
    await act(async () => buttonNamed("Edit", strengths)!.click());
    await act(async () => typeInto(textarea(), "They plan the week ahead."));
    await act(async () => buttonNamed("Save", document.querySelector('[role="dialog"]')!)!.click());
    await until(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]).toEqual({
      method: "PUT",
      url: "/api/narratives/narratives/n1/paragraphs/strengths/1",
      body: { text: "They plan the week ahead.", revision: 3, reviewer: "Jordan Lee" },
    });

    await until(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    await act(async () => buttonNamed("Edit", strengths)!.click());
    await act(async () => buttonNamed("Restore generated", document.querySelector('[role="dialog"]')!)!.click());
    await until(() => expect(puts()).toHaveLength(2));
    expect(puts()[1].body).toEqual({ text: null, revision: 3, reviewer: "Jordan Lee" });
  });

  it("says once why an edit wasn't saved: in the dialog, without a toast too", async () => {
    const toast = vi.spyOn(notify, "error");
    edit = () => Response.json({ detail: "Someone changed this narrative first: reload it." }, { status: 409 });
    await show();
    const strengths = host.querySelector('[aria-labelledby="section-strengths"]')!;
    await act(async () => buttonNamed("Edit", strengths)!.click());
    await act(async () => typeInto(textarea(), "Something else."));
    await act(async () => buttonNamed("Save", document.querySelector('[role="dialog"]')!)!.click());
    await until(() => expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain("Someone changed this narrative first"));
    expect(toast).not.toHaveBeenCalled();
  });

  it("withdraws an approved narrative", async () => {
    view = { ...VIEW, narratives: { latest: { ...LATEST, status: "approved", approved_by: "Sam", approved_at: "2026-12-02T09:00:00Z" }, approved: null } };
    await show();
    await act(async () => buttonNamed("Withdraw from the report", host)!.click());
    await until(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]).toEqual({
      method: "PUT",
      url: "/api/narratives/narratives/n1/approval",
      body: { approved: false, revision: 3, acknowledge_stale: false, reviewer: "Jordan Lee" },
    });
  });

  it("shows a paragraph's exact model input", async () => {
    await show();
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Model input: Planning the Work"]')!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    await until(() => expect(dialog.textContent).toContain('"language": "English"'));
    expect(dialog.textContent).toContain("Strengths 1 · PLAN");
    expect(dialog.textContent).toContain("digest b012345678");
    expect(calls.some((call) => call.url === "/api/narratives/participants/p1/preview")).toBe(true);
  });

  it("keeps a skipped participant's stored narrative readable and withdrawable", async () => {
    const approved: Narrative = { ...LATEST, status: "approved", approved_by: "Sam", approved_at: "2026-12-02T09:00:00Z" };
    view = {
      ...VIEW,
      skip: "None of their competencies is rated yet.",
      ranking: null,
      category: null,
      sections: [],
      issues: [],
      calls: 0,
      source_digest: null,
      narratives: { latest: approved, approved },
    };
    await show();
    expect(host.querySelector('[role="status"]')?.textContent).toContain("None of their competencies is rated yet.");
    expect(host.textContent).toContain("They plan ahead.");
    expect(host.textContent).not.toContain("not in today’s plan");
    expect(buttonNamed("Withdraw from the report", host)).toBeTruthy();
    expect(buttonNamed("Generate again", host)?.disabled).toBe(true);
    expect(host.querySelector('section[aria-label="Plan"]')).toBeNull();
  });

  it("asks before cancelling a run that writes other participants too", async () => {
    view = { ...VIEW, active_runs: [{ id: "r1", level: "Operations Lead", model: "fake-model", created_at: "2026-12-01T10:00:00Z", job_id: "j1", status: "running", participants: 5 }] };
    await show();
    await act(async () => buttonNamed("Cancel the run", host)!.click());
    const confirm = document.querySelector('[role="alertdialog"]')!;
    expect(confirm.textContent).toContain("The run writes 4 other participants too");
    expect(calls.some((call) => call.url.endsWith("/cancel"))).toBe(false);
    await act(async () => buttonNamed("Stop the run", confirm)!.click());
    await until(() => expect(calls.find((call) => call.url === "/api/narratives/runs/r1/cancel")).toBeTruthy());
    expect(calls.find((call) => call.url === "/api/narratives/runs/r1/cancel")!.body).toEqual({ reviewer: "Jordan Lee" });
  });
});
