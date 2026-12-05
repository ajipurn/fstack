// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query";
import { NarrativePage } from "../narratives/NarrativePage";
import { ParticipantsPage } from "../narratives/ParticipantsPage";
import { writeReviewer } from "../narratives/reviewer";
import type { NarrativeView, Participant } from "../narratives/types";
import type { Breakdown, Instrument, IntegrationParticipant, ResultsImport, ResultsReport, Source } from "./types";

vi.mock("../../lib/sound", () => ({ cues: {}, play: () => {} }));
vi.mock("../../ui/Morph", () => ({ Morph: ({ children }: { children: string | number }) => String(children) }));
vi.mock(import("../../lib/download"), async (original) => ({ ...(await original()), saveBlob: vi.fn() }));

// Generous: these tests share the machine with every other suite.
const WAIT = { timeout: 5000 };
const LEVEL = "Operations Lead";

const brief = (code: string, name: string, patch: Partial<Instrument> = {}) =>
  ({ code, name, scope: "key_action", kind: "colour", required: true, ...patch }) as Instrument;
const INSTRUMENTS = [brief("SIM", "Simulation"), brief("INT", "Interview", { kind: "level" }), brief("PQ", "Questionnaire", { kind: "score", required: false })];

const person = (id: string, ref: string, name: string): Participant => ({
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
  coverage: { competencies: { rated: 1, total: 2, missing: ["SOLVE"] }, key_actions: { marked: 2, total: 3, missing: ["SOLVE-1"] } },
  ratings_import: null,
});

const STATUS = (id: string, ref: string, patch: Partial<IntegrationParticipant>): IntegrationParticipant => ({
  participant_id: id,
  ref,
  name: ref,
  level: LEVEL,
  status: null,
  reasons: [],
  computed_at: "2026-12-01T10:00:00Z",
  key_actions: {},
  instruments: [],
  ...patch,
});

const SOURCE: Source = { rating_source: "integration", sources: ["import", "integration"], imported_participants: 0, published_participants: 2, computed: { final: 1, pending: 1 } };

const REPORT: ResultsReport = {
  import: { id: "x2", source_file: "results.xlsx", imported_by: "Jordan Lee", imported_at: "2026-12-02T09:00:00Z" },
  sheets: [
    { sheet: "SIM", instrument: "SIM", header_row: 1, columns: ["PLAN-1", "PLAN-2"], notes: [], rows: 2, empty_rows: 1, matched: 2, results: 4, reasons: 0 },
    { sheet: "pq", instrument: "PQ", header_row: 2, columns: ["PLAN"], notes: ["PLAN"], rows: 2, empty_rows: 0, matched: 1, results: 1, reasons: 1 },
  ],
  matched: 2,
  unmatched: [{ sheet: "pq", row: 4, email: "nobody@example.com", ref: null }],
  unmatched_count: 1,
  participants: [
    { participant_id: "p1", ref: "P-001", matched_by: "email", instruments: ["SIM", "PQ"], status: "final" },
    { participant_id: "p2", ref: "P-002", matched_by: "ref", instruments: ["SIM"], status: "pending" },
  ],
  status: { final: 1, pending: 1 },
};

const IMPORTS: ResultsImport[] = [
  {
    id: "x1",
    source_file: "simulation.xlsx",
    source_sha256: "0123456789abcdef",
    imported_by: "Jordan Lee",
    imported_at: "2026-12-01T09:30:00Z",
    participants: 2,
    results: 6,
    summary: { sheets: REPORT.sheets.slice(0, 1), matched: 2, unmatched: [], unmatched_count: 0 },
  },
];

const VIEW: NarrativeView = {
  participant: { id: "p1", ref: "P-001", name: "Avery Stone", level: LEVEL, revision: 2 },
  level: LEVEL,
  language: "en",
  rules: { ranking: "ranking@1", selection: "selection@1" },
  skip: null,
  active_runs: [],
  last_problem: null,
  ranking: null,
  category: null,
  sections: [],
  skipped: [],
  issues: ["provisional"],
  calls: 0,
  source_digest: null,
  narratives: { latest: null, approved: null },
};

const contribution = (instrument: string, patch: Partial<Breakdown["competencies"][number]["key_actions"][number]["contributions"][number]>) => ({
  instrument,
  kind: "colour" as const,
  required: true,
  weight: 0,
  value: null,
  colour: null,
  points: null,
  used: null,
  reason: null,
  note: null,
  ...patch,
});

const BREAKDOWN: Breakdown = {
  participant: { id: "p1", ref: "P-001", email: null, name: "Avery Stone", level: LEVEL },
  rating_source: "integration",
  status: "pending",
  rule: "integration@1",
  params_digest: "a",
  inputs_digest: "b",
  reasons: ["Waiting for INT on PLAN-2."],
  computed_at: "2026-12-01T10:00:00Z",
  colour_value: 0.75,
  neutral_band: 0.2,
  instruments: INSTRUMENTS,
  competencies: [
    {
      code: "PLAN",
      name: "Planning the Work",
      status: "pending",
      red: 0,
      yellow: 0,
      green: 1,
      rating: null,
      rating_label: null,
      reason: "Waiting for PLAN-2.",
      key_actions: [
        {
          code: "PLAN-1",
          name: "Sets priorities",
          status: "provisional",
          score: 0.46875,
          colour: "green",
          weights_from: "default",
          contributions: [
            contribution("SIM", { weight: 500, colour: "green", points: 0.75, used: 0.625 }),
            contribution("INT", { kind: "level", weight: 300, value: 3, colour: "yellow", points: 0, used: 0.375 }),
            contribution("PQ", { kind: "score", required: false, weight: 200, reason: "not_rated", note: "Left early." }),
          ],
          waiting: [],
          left_out: ["PQ"],
          problem: null,
        },
        {
          code: "PLAN-2",
          name: "Plans ahead",
          status: "pending",
          score: null,
          colour: null,
          weights_from: "key_action",
          contributions: [contribution("INT", { kind: "level", weight: 1000, reason: "missing" })],
          waiting: ["INT"],
          left_out: [],
          problem: null,
        },
      ],
    },
  ],
};

let host: HTMLDivElement;
let root: Root;
let calls: { method: string; url: string; body: unknown; headers: Record<string, string> }[];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const headers = (init.headers ?? {}) as Record<string, string>;
      calls.push({ method, url, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined, headers });
      const path = url.split("?")[0];
      if (path === "/api/narratives/library") return Response.json({ levels: [{ level: LEVEL, competencies: [] }], rating_levels: [] });
      if (path === "/api/narratives/participants") return Response.json([person("p1", "P-001", "Avery Stone"), person("p2", "P-002", "Blake Moss")]);
      if (path === "/api/narratives/summaries") return Response.json({});
      if (path === "/api/narratives/participants/p1/narrative") return Response.json(VIEW);
      if (path === "/api/narratives/settings") return Response.json({ language: "en", languages: [{ code: "en", name: "English" }] });
      if (path === "/api/integration/source") return Response.json(SOURCE);
      if (path === "/api/integration/instruments") return Response.json(INSTRUMENTS);
      if (path === "/api/integration/participants") {
        return Response.json([
          STATUS("p1", "P-001", { status: "final", key_actions: { final: 3 }, instruments: ["SIM", "INT"] }),
          STATUS("p2", "P-002", { status: "pending", reasons: ["Waiting for SIM on PLAN-1."], key_actions: { final: 2, pending: 1 } }),
        ]);
      }
      if (path === "/api/integration/participants/p1") return Response.json(BREAKDOWN);
      if (path === "/api/integration/results" && method === "POST") return Response.json(REPORT);
      if (path === "/api/integration/results/imports") return Response.json(IMPORTS);
      if (path === "/api/integration/results/imports/x1" && method === "DELETE") return Response.json({ id: "x1", participants: 2 });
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

async function show(at: string, ready: () => void) {
  const router = createMemoryRouter(
    [
      { path: "/participants", element: <ParticipantsPage /> },
      { path: "/participants/:id", element: <NarrativePage /> },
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
  await until(ready);
}

async function until(check: () => void) {
  await act(async () => {
    await vi.waitFor(check, WAIT);
  });
}

const buttonNamed = (name: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === name);
const menuItems = () => [...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent);
const rowText = (id: string) => host.querySelector(`tbody tr[data-key="${id}"]`)?.textContent ?? "";

describe("the participants board with integration", () => {
  it("shows each participant's integration status, and takes instrument results instead of ratings workbooks", async () => {
    await show("/participants", () => expect(rowText("p2")).toContain("Pending"));
    expect(rowText("p1")).toContain("Final");
    const pending = host.querySelector('tbody tr[data-key="p2"] [role="img"][aria-label^="Pending"]')!;
    expect(pending.getAttribute("aria-label")).toContain("Waiting for SIM on PLAN-1. Key actions: 2 final · 1 pending.");
    expect([...host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual(["Participants (2)", "Instrument imports", "Runs"]);

    await act(async () => buttonNamed("Import", host)!.click());
    expect(menuItems()).toEqual(["Participants (roster)…", "Instrument results…"]);
    await act(async () => (document.querySelector('[role="menuitem"]:last-child') as HTMLElement).click());

    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain("Import instrument results");
    expect(buttonNamed("Template workbook", dialog)).toBeTruthy();
    const input = dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(["xlsx"], "results.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    await act(async () => buttonNamed("Import", dialog)!.click());
    await until(() => expect(dialog.textContent).toContain("Matched 2 participants"));
    const post = calls.find((call) => call.method === "POST")!;
    expect(post.url).toBe("/api/integration/results");
    expect(post.headers).toMatchObject({ "X-Filename": "results.xlsx", "X-Reviewer": "Jordan%20Lee" });
    const sheets = [...dialog.querySelectorAll('[aria-label="Sheets read"] tbody tr')].map((tr) => tr.textContent);
    expect(sheets[0]).toContain("SIM");
    expect(sheets[1]).toContain("pq");
    expect(dialog.textContent).toContain("1 final · 1 pending");
    expect(dialog.textContent).toContain("Matched by ref");
    const unmatched = dialog.querySelector('[aria-label="Rows that match no participant"]')!;
    expect(unmatched.textContent).toContain("pq");
    expect(unmatched.textContent).toContain("nobody@example.com");
  });

  it("offers the integration workbook among the downloads", async () => {
    await show("/participants", () => expect(rowText("p1")).toContain("Final"));
    await act(async () => buttonNamed("Download", host)!.click());
    expect(menuItems()).toContain("Integration results (XLSX)");
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent === "Integration results (XLSX)")!;
    await act(async () => item.click());
    await until(() => expect(calls.find((call) => call.url === "/api/integration/export")).toBeTruthy());
    expect(calls.find((call) => call.url === "/api/integration/export")!.body).toEqual({ level: LEVEL });
  });

  it("lists the instrument imports in place of the ratings imports, and deletes one with the reviewer", async () => {
    await show("/participants?tab=imports", () => expect(host.textContent).toContain("simulation.xlsx"));
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Instrument imports");
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Delete simulation.xlsx"]')!.click());
    const confirm = document.querySelector('[role="alertdialog"]')!;
    expect(confirm.textContent).toContain("6 results of 2 participants come from it");
    await act(async () => buttonNamed("Delete", confirm)!.click());
    await until(() => expect(calls.find((call) => call.method === "DELETE")).toBeTruthy());
    const sent = calls.find((call) => call.method === "DELETE")!;
    expect(sent.url).toBe("/api/integration/results/imports/x1");
    expect(sent.headers["X-Reviewer"]).toBe("Jordan%20Lee");
  });
});

describe("a participant's ratings", () => {
  it("breaks each competency down to its key actions and their instruments", async () => {
    await show("/participants/p1?tab=ratings", () => expect(host.querySelector('[aria-label="Ratings breakdown"]')).toBeTruthy());
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Ratings");
    const text = host.textContent ?? "";
    expect(text).toContain("Waiting for INT on PLAN-2.");
    const competency = host.querySelector('tr[data-competency="PLAN"]')!;
    expect(competency.textContent).toContain("Planning the Work");
    expect(competency.textContent).toContain("Waiting for PLAN-2.");
    expect(competency.querySelector('[role="img"]')!.getAttribute("aria-label")).toBe("0 red · 0 yellow · 1 green");

    const [first, second] = [...host.querySelectorAll('[aria-label="Ratings breakdown"] tbody tr:not([data-competency])')];
    const cells = [...first.querySelectorAll("td")].map((td) => td.textContent);
    expect(cells[0]).toBe("Sets prioritiesPLAN-1 · default weights");
    expect(cells[1]).toBe("green62.5% of the score");
    expect(cells[2]).toBe("337.5% of the score");
    expect(cells[3]).toBe("not ratedweight 20%“Left early.”");
    expect(cells[4]).toBe("+0.47");
    expect(cells[5]).toContain("+");
    expect(cells[6]).toBe("ProvisionalWithout PQ (optional): its weight went to the others.");
    expect(second.textContent).toContain("no result");
    expect(second.textContent).toContain("Waiting for INT.");
  });

  it("keeps the narrative in its own tab, with the provisional issue said in words", async () => {
    await show("/participants/p1", () => expect(host.querySelector("h1")?.textContent).toBe("Avery Stone"));
    await until(() => expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Narrative"));
    expect(host.textContent).toContain("Their ratings are provisional: an optional instrument's result is missing");
    await act(async () => (host.querySelector('[role="tab"]:last-child') as HTMLElement).click());
    await until(() => expect(host.querySelector('[aria-label="Ratings breakdown"]')).toBeTruthy());
  });
});
