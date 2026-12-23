// @vitest-environment happy-dom
import { act } from "react";
import { expect, it, vi } from "vitest";
import { signIn } from "../../test/session";
import { EvalRunPage } from "./EvalRunPage";
import { button, dialog, press, renderPage, settle, where } from "./testApi";
import type { AnswerBrief, CaseDetail, EvalRunDetail } from "./types";

vi.mock("../../lib/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const at = "2026-12-01T00:00:00Z";
const answer = (failed: number[] | null, change: AnswerBrief["change"] = "same", patch: Partial<AnswerBrief> = {}): AnswerBrief => ({
  status: "done",
  failed,
  error: null,
  cost_usd: 0.001,
  latency_ms: 900,
  change,
  ...patch,
});
const score = { graded: 3, passed: 2, errors: 0, better: 0, worse: 0, compared: 3, cost_usd: 0.003, latency_ms: 900 };
const candidate = { version_id: "v", draft: false, digest: "", provider: "OpenAI", model: "mini", reasoning_effort: null };
const RUN: EvalRunDetail = {
  id: "r1",
  set_id: "e1",
  eval_name: "Tone",
  prompt_key: "rewrite",
  cases: 3,
  status: "completed",
  error: null,
  job_id: "j1",
  job_status: "succeeded",
  stopping: false,
  resumable: false,
  created_at: at,
  finished_at: at,
  usage: { calls: 6, input_tokens: 10, output_tokens: 10, cost_usd: 0.006 },
  checks: [
    { kind: "contains", value: "Rp" },
    { kind: "judge", value: "It is polite." },
  ],
  judge_provider: "OpenAI",
  judge_model: "large",
  candidates: [
    { ...candidate, ...score, id: "a", position: 0, version: 1 },
    { ...candidate, ...score, id: "b", position: 1, version: 2, draft: true, better: 1, worse: 1 },
  ],
  results: [
    { id: "c1", position: 1, name: "One", preview: "{}", answers: [answer([]), answer([])] },
    { id: "c2", position: 2, name: "Two", preview: "{}", answers: [answer([0]), answer([], "better")] },
    { id: "c3", position: 3, name: "Three", preview: "{}", answers: [answer([]), answer([1], "worse")] },
  ],
};
const THREE: CaseDetail = {
  id: "c3",
  position: 3,
  name: "Three",
  variables: { text: "Hello" },
  expected: "",
  answers: [
    { status: "done", output: "Rp 5, please.", verdicts: [{ passed: true, reason: "" }, { passed: true, reason: "It says please." }], error: null, cost_usd: 0, latency_ms: 900 },
    { status: "done", output: "Rp 5.", verdicts: [{ passed: true, reason: "" }, { passed: false, reason: "It is curt." }], error: null, cost_usd: 0, latency_ms: 900 },
  ],
};

const open = (patch: Partial<EvalRunDetail> = {}, api: Record<string, unknown> = {}) =>
  renderPage(
    { path: "/evals/:evalId/runs/:runId", url: "/evals/e1/runs/r1", page: <EvalRunPage /> },
    Object.assign(api, { "/evals/runs/r1": { ...RUN, ...patch }, "/evals/runs/r1/cases/c3": THREE, "/health": { status: "ok" } }),
  );
/** Until the page has polled once more. */
const polled = () => act(async () => new Promise((resolve) => setTimeout(resolve, 1700)));
const table = (name: string) => document.querySelector<HTMLElement>(`[aria-label="${name}"]`)!;
/** A table's rows as a person reads them, without its headers. */
const rows = (name: string) => [...table(name).querySelectorAll("tbody tr")].map((row) => [...row.children].map((cell) => cell.textContent?.trim()));

it("puts the cases that got worse first, and names no winner", async () => {
  signIn();
  await open();
  expect(rows("Cases")).toEqual([
    ["Three{}", "Passed", "Failedworse, 1 of 2 checks"],
    ["One{}", "Passed", "Passed"],
    ["Two{}", "Failed1 of 2 checks", "Passedbetter"],
  ]);
  expect(rows("Candidates").map((row) => row[2])).toEqual(["the first", "1 better, 1 worse"]);
  expect(document.body.textContent).not.toMatch(/winner|best/i);
});

it("shows only the cases that got better, worse, or failed", async () => {
  signIn();
  await open();
  const names = () => rows("Cases").map((row) => row[0]);
  await press("Worse · 1");
  expect(names()).toEqual(["Three{}"]);
  await press("Better · 1");
  expect(names()).toEqual(["Two{}"]);
  await press("Failed · 2");
  expect(names()).toEqual(["Three{}", "Two{}"]);
});

it("opens a case with every answer and why each check passed or failed", async () => {
  signIn();
  await open();
  const cell = [...table("Cases").querySelectorAll("td, th")].find((one) => one.textContent?.startsWith("Three"))!;
  await act(async () => (cell as HTMLElement).click());
  await settle();
  const second = dialog()!.querySelector<HTMLElement>('section[aria-label="v2 draft"]')!;
  expect(second.textContent).toContain("Rp 5.");
  expect(second.textContent).toContain("It is polite.It is curt.");
  expect(second.querySelectorAll('[aria-label="Failed"]')).toHaveLength(1);
  expect(button("Previous case", dialog()!)!.disabled).toBe(true);
  expect(button("Next case", dialog()!)!.disabled).toBe(false);
});

it("offers Resume for the answers a run lacks", async () => {
  signIn();
  const failed = answer(null, null, { status: "error", error: "Rate limited.", cost_usd: null, latency_ms: null });
  const results = [RUN.results[0], { ...RUN.results[1], answers: [failed, null] }, RUN.results[2]];
  const candidates = RUN.candidates.map((one, n) => ({ ...one, graded: 2, errors: n ? 0 : 1 }));
  const sent = await open({ status: "failed", resumable: true, error: "1 of 6 answers failed.", results, candidates });
  expect(document.body.textContent).toContain("2 answers are missing");
  expect(rows("Cases").find((row) => row[0] === "Two{}")).toEqual(["Two{}", "Error", "Not asked"]);
  await press("Resume");
  expect(sent).toEqual([{ method: "POST", url: "/evals/runs/r1/resume", body: {} }]);
});

it("keeps the cases in their order, and offers Cancel, while the run moves", async () => {
  signIn();
  const sent = await open({ status: "running", job_status: "running", finished_at: null });
  expect(rows("Cases").map((row) => row[0])).toEqual(["One{}", "Two{}", "Three{}"]);
  await press("Cancel run");
  expect(sent).toEqual([{ method: "POST", url: "/evals/runs/r1/cancel", body: {} }]);
});

it("reads an open case again when its answers are graded, as the run ends", async () => {
  signIn();
  const api: Record<string, unknown> = {};
  const [one, two, three] = RUN.results;
  const waiting = { ...three, answers: [three.answers[0], answer(null, null, { status: "answered" })] };
  await open({ status: "running", results: [one, two, waiting] }, api);
  api["/evals/runs/r1/cases/c3"] = { ...THREE, answers: [THREE.answers[0], { ...THREE.answers[1], status: "answered", verdicts: null }] };
  const cell = [...table("Cases").querySelectorAll("td, th")].find((found) => found.textContent?.startsWith("Three"))!;
  await act(async () => (cell as HTMLElement).click());
  await settle();
  expect(dialog()!.textContent).not.toContain("It is curt.");
  api["/evals/runs/r1/cases/c3"] = THREE;
  api["/evals/runs/r1"] = RUN;
  await polled();
  await settle();
  expect(dialog()!.textContent).toContain("It is curt.");
});

it("waits for a cancelled run's last answers before it offers Resume", async () => {
  signIn();
  const api: Record<string, unknown> = {};
  await open({ status: "cancelled", stopping: true }, api);
  expect(button("Resume")).toBeUndefined();
  api["/evals/runs/r1"] = { ...RUN, status: "cancelled", resumable: true };
  await polled();
  await settle();
  expect(button("Resume")).toBeDefined();
});

it("says a run is gone once it was deleted elsewhere", async () => {
  signIn();
  const api: Record<string, unknown> = {};
  await open({ status: "running" }, api);
  delete api["/evals/runs/r1"];
  await polled();
  await settle();
  expect(document.body.textContent).toContain("Run not found");
});

it("compares nothing with a first candidate that never answered", async () => {
  signIn();
  const [first, second] = RUN.candidates;
  await open({ candidates: [{ ...first, graded: 0, passed: 0, errors: 3 }, { ...second, better: 0, worse: 0, compared: 0 }] });
  expect(rows("Candidates").map((row) => row[2])).toEqual(["the first", "—"]);
});

it("asks before deleting a run, then goes back to its eval", async () => {
  signIn();
  const sent = await open();
  await press("Delete run");
  expect(sent).toEqual([]);
  await press("Delete run", dialog()!);
  expect(sent).toEqual([{ method: "DELETE", url: "/evals/runs/r1", body: undefined }]);
  expect(where()).toBe("/evals/e1");
});
