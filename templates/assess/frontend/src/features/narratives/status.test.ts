import { describe, expect, it } from "vitest";
import type { PromptSummary } from "../../lib/types";
import {
  canRetry,
  coverageState,
  filterCounts,
  issueText,
  matches,
  moved,
  narrativeStatus,
  pageRows,
  plannedCalls,
  promptProblems,
  runProgress,
  search,
  shownNarrative,
  slots,
  writable,
} from "./status";
import type { Coverage, Narrative, NarrativeBrief, Paragraph, Participant, PlannedUnit, Summary } from "./types";

const brief = (patch: Partial<NarrativeBrief> = {}): NarrativeBrief => ({
  id: "n1",
  participant_id: "p1",
  status: "draft",
  source_digest: "d",
  revision: 1,
  created_at: "2026-12-01T10:00:00Z",
  approved_at: null,
  approved_by: null,
  stale: false,
  inputs_changed: false,
  ...patch,
});
const summary = (patch: Partial<Summary> = {}): Summary => ({ skip: null, calls: 8, latest: null, approved: null, active_run: null, ...patch });

describe("narrativeStatus", () => {
  it("reads nothing yet, a skip, a draft and an approval, stale or not", () => {
    expect(narrativeStatus(undefined)).toMatchObject({ kind: "none", label: "Not generated", stale: false });
    expect(narrativeStatus(summary({ skip: "None of their competencies is rated yet." }))).toMatchObject({
      kind: "skipped",
      label: "Can't generate",
      hint: "None of their competencies is rated yet.",
    });
    expect(narrativeStatus(summary({ latest: brief() }))).toMatchObject({ kind: "draft", label: "Draft", tone: "neutral" });
    expect(narrativeStatus(summary({ latest: brief({ stale: true }) }))).toMatchObject({ kind: "draft", label: "Draft · stale", tone: "warn", stale: true });
    const approved = brief({ status: "approved" });
    expect(narrativeStatus(summary({ latest: approved, approved }))).toMatchObject({ kind: "approved", label: "In report", tone: "ok", newer: false });
    expect(narrativeStatus(summary({ latest: brief({ id: "n2" }), approved: brief({ status: "approved", stale: true }) }))).toMatchObject({
      kind: "approved",
      label: "In report · stale",
      stale: true,
      newer: true,
    });
    expect(narrativeStatus(summary({ active_run: "r1" })).running).toBe(true);
  });

  it("filters and counts the board by status", () => {
    const statuses = [
      narrativeStatus(summary()),
      narrativeStatus(summary({ latest: brief() })),
      narrativeStatus(summary({ latest: brief({ stale: true }) })),
      narrativeStatus(summary({ approved: brief({ status: "approved" }), latest: brief({ status: "approved" }) })),
      narrativeStatus(summary({ skip: "no ratings" })),
    ];
    expect(filterCounts(statuses)).toEqual({ all: 5, none: 1, draft: 2, approved: 1, stale: 1, skipped: 1 });
    expect(statuses.filter((status) => matches(status, "stale"))).toHaveLength(1);
    expect(statuses.filter((status) => matches(status, "all"))).toHaveLength(5);
  });
});

describe("the board's selection", () => {
  const summaries = { a: summary({ calls: 8 }), b: summary({ skip: "no ratings", calls: 0 }), c: summary({ calls: 5 }) };

  it("generates only the participants a run can write, and counts their calls", () => {
    expect(writable(["a", "b", "c", "gone"], summaries)).toEqual(["a", "c"]);
    expect(writable(["a"], undefined)).toEqual([]);
    expect(plannedCalls(["a", "c"], summaries)).toBe(13);
  });
});

describe("coverageState", () => {
  const coverage = (rated: number, marked: number, missing: string[] = []): Coverage => ({
    competencies: { rated, total: 3, missing: missing.filter((code) => !code.includes("-")) },
    key_actions: { marked, total: 8, missing: missing.filter((code) => code.includes("-")) },
  });

  it("says what is rated and marked, and names what is missing", () => {
    expect(coverageState(coverage(3, 8))).toMatchObject({ label: "3/3 rated · 8/8 marked", tone: "ok", complete: true });
    expect(coverageState(coverage(2, 7, ["TEAM", "SOLVE-2"]))).toMatchObject({
      label: "2/3 rated · 7/8 marked",
      tone: "warn",
      hint: "No rating or mark yet: TEAM, SOLVE-2",
      complete: false,
    });
    expect(coverageState(coverage(0, 0))).toMatchObject({ label: "No ratings", tone: "neutral" });
  });
});

describe("search and paging", () => {
  const person = (ref: string, name: string, email: string | null): Participant =>
    ({ id: ref, ref, name, email, level: "Operations Lead" }) as Participant;
  const rows = [person("P-001", "Avery Stone", "avery@example.com"), person("P-002", "Blake Moss", null), person("P-003", "Casey Hart", "casey@example.com")];

  it("finds a participant by ref, name or email in any case", () => {
    expect(search(rows, "").map((row) => row.ref)).toEqual(["P-001", "P-002", "P-003"]);
    expect(search(rows, "p-002").map((row) => row.ref)).toEqual(["P-002"]);
    expect(search(rows, "HART").map((row) => row.ref)).toEqual(["P-003"]);
    expect(search(rows, "example.com").map((row) => row.ref)).toEqual(["P-001", "P-003"]);
  });

  it("pages the rows", () => {
    expect(pageRows(rows, 1, 2).map((row) => row.ref)).toEqual(["P-001", "P-002"]);
    expect(pageRows(rows, 2, 2).map((row) => row.ref)).toEqual(["P-003"]);
    expect(pageRows(rows, 0, 2)).toHaveLength(2);
  });
});

describe("plan issues", () => {
  it("are sentences, naming the codes they are about", () => {
    expect(issueText("unmarked:PLAN-2")).toBe("PLAN-2 has no mark: it is left out of the paragraphs.");
    expect(issueText("activity_fallback:SOLVE-2")).toContain("SOLVE-2 has no activity phrase");
    expect(issueText("strengths_short")).toContain("Fewer than two");
    expect(issueText("provisional")).toContain("provisional: an optional instrument's result is missing");
    expect(issueText("something_new")).toBe("something_new");
  });
});

describe("runs", () => {
  it("counts the participants done and says when a run can be retried", () => {
    expect(runProgress({ counts: { queued: 2, succeeded: 3, failed: 1, skipped: 1 } })).toEqual({ done: 5, total: 7 });
    expect(canRetry({ status: "failed", stopping: false })).toBe(true);
    expect(canRetry({ status: "cancelled", stopping: true })).toBe(false);
    expect(canRetry({ status: "succeeded", stopping: false })).toBe(false);
    expect(canRetry({ status: "running", stopping: false })).toBe(false);
  });

  it("finds the section prompts a run can't use yet", () => {
    const prompt = (key: string, active: string | null) => ({ key, active_version_id: active }) as PromptSummary;
    const all = ["strengths", "development", "advice", "competency_summary", "executive_summary"].map((s) => prompt(`narrative_${s}`, "v1"));
    expect(promptProblems(undefined)).toEqual([]);
    expect(promptProblems(all)).toEqual([]);
    expect(promptProblems([...all.slice(1, 4), prompt("narrative_executive_summary", null)])).toEqual([
      { key: "narrative_strengths", problem: "missing: add it with uv run tasks.py seed" },
      { key: "narrative_executive_summary", problem: "has no published version" },
    ]);
  });
});

describe("the narrative's slots", () => {
  const unit = (section: PlannedUnit["section"], slot: number, code: string | null): PlannedUnit => ({
    section,
    slot,
    title: section,
    competency_code: code,
    competency_name: code,
    key_actions: [],
    offered: {},
    digest: "x",
  });
  const paragraph = (section: Paragraph["section"], slot: number, code: string | null) => ({ section, slot, competency_code: code }) as Paragraph;
  const narrative = (id: string, paragraphs: Paragraph[]) => ({ id, paragraphs }) as Narrative;

  it("matches today's plan with what was written, in report order", () => {
    const view = { sections: [unit("strengths", 2, "TEAM"), unit("strengths", 1, "PLAN"), unit("executive_summary", 1, null)] };
    const written = narrative("n1", [paragraph("strengths", 1, "SOLVE"), paragraph("development", 1, "TEAM"), paragraph("executive_summary", 1, null)]);
    const found = slots(view, written);
    expect([...found.keys()]).toEqual(["strengths", "development", "advice", "competency_summary", "executive_summary"]);
    const strengths = found.get("strengths")!;
    expect(strengths.map((s) => [s.slot, s.unit?.competency_code, s.paragraph?.competency_code])).toEqual([
      [1, "PLAN", "SOLVE"],
      [2, "TEAM", undefined],
    ]);
    expect(moved(strengths[0])).toBe(true);
    expect(moved(strengths[1])).toBe(false);
    expect(found.get("development")![0].unit).toBeUndefined();
    expect(moved(found.get("executive_summary")![0])).toBe(false);
    expect(slots(view, null).get("strengths")!.every((s) => !s.paragraph)).toBe(true);
  });

  it("shows the latest narrative, or the approved one when asked", () => {
    const latest = narrative("n2", []);
    const approved = narrative("n1", []);
    expect(shownNarrative({ narratives: { latest, approved } }, "latest")).toBe(latest);
    expect(shownNarrative({ narratives: { latest, approved } }, "approved")).toBe(approved);
    expect(shownNarrative({ narratives: { latest: null, approved } }, "latest")).toBe(approved);
    expect(shownNarrative({ narratives: { latest, approved: null } }, "approved")).toBe(latest);
  });
});
