import { expect, it } from "vitest";
import { callAt, canCancel, isMoving, RUN_STATUS, runCard, runStatus, runTask } from "./runs";
import type { AgentRunDetail, AgentRunStatus, AgentStep } from "./types";

const STATUSES: AgentRunStatus[] = ["queued", "running", "waiting", "completed", "failed", "cancelled", "interrupted"];

const turn: AgentStep = {
  started_at: "2026-12-01T10:00:00Z",
  finished_at: "2026-12-01T10:00:02Z",
  name: "model turn 1",
  kind: "model",
  output: {
    text: "I'll look first.",
    calls: [
      { id: "c1", name: "current_time", arguments: {} },
      { id: "c2", name: "save_note", arguments: { text: "Total: 12.50" } },
    ],
  },
};
const clock: AgentStep = {
  started_at: "2026-12-01T10:00:02Z",
  finished_at: "2026-12-01T10:00:03Z",
  name: "tool 1.1 current_time",
  kind: "tool",
  output: { name: "current_time", arguments: {}, output: "2026-12-01T10:00:02Z\nUTC" },
};
const decided = (decision: "approved" | "rejected", extra: { reason?: string; awaiting?: string } = {}): AgentStep => ({
  started_at: "2026-12-01T10:00:30Z",
  finished_at: "2026-12-01T10:00:30Z",
  name: "approval 1.2",
  kind: "approval",
  output: { decision, by: "dashboard", ...extra },
});
const note: AgentStep = {
  started_at: "2026-12-01T10:00:31Z",
  finished_at: "2026-12-01T10:00:32Z",
  name: "tool 1.2 save_note",
  kind: "tool",
  output: { name: "save_note", arguments: { text: "Total: 12.50" }, output: "The person rejected this action." },
};
const answer: AgentStep = {
  started_at: "2026-12-01T10:00:32Z",
  finished_at: "2026-12-01T10:00:36Z",
  name: "model turn 2",
  kind: "model",
  output: { text: "The total is 12.50.", calls: [] },
};

function run(over: Partial<AgentRunDetail>): AgentRunDetail {
  return {
    id: "r1", session_id: "s1", seq: 1, agent_id: "a1", agent_name: "Support triage", input: "Read the receipt", status: "running", model: "m", turns: 1,
    error: null, approval_label: null, awaiting: null, job_id: "j1", job_status: "running", resumable: false,
    created_at: "2026-12-01T09:59:58Z", updated_at: "2026-12-01T09:59:58Z", finished_at: null, answer: null, provider: "OpenAI", prompt_key: "agent", prompt_version: 1,
    steps: [turn], notes: [], usage: { calls: 1, input_tokens: 1, output_tokens: 1, cost_usd: 0 }, attachments: [],
    ...over,
  };
}

const NOW = Date.parse("2026-12-01T10:00:10Z");

it("labels every status with a tone, and one it doesn't know as it is", () => {
  expect(Object.keys(RUN_STATUS).sort()).toEqual([...STATUSES].sort());
  for (const status of STATUSES) expect(runStatus(status).label).not.toBe("");
  expect(runStatus("waiting")).toEqual({ label: "Needs approval", tone: "warn" });
  expect(runStatus("paused")).toEqual({ label: "paused", tone: "neutral" });
});

it("follows queued and running runs, and cancels a waiting one too", () => {
  expect(STATUSES.filter(isMoving)).toEqual(["queued", "running"]);
  expect(STATUSES.filter(canCancel)).toEqual(["queued", "running", "waiting"]);
});

it("finds the call an approval is about", () => {
  expect(callAt([turn], "1.2")?.name).toBe("save_note");
  expect(callAt([turn], "2.1")).toBeUndefined();
  expect(callAt([turn], "")).toBeUndefined();
});

it("gives pui's AgentRun a state for every status, never an idle one", () => {
  const card = Object.fromEntries(STATUSES.map((status) => [status, runCard(run({ status }), NOW).status]));
  expect(card).toEqual({
    queued: "working", running: "working", waiting: "waiting", completed: "done",
    failed: "failed", cancelled: "stopped", interrupted: "stopped",
  });
});

it("shows what the model chose, what each tool did, and what the run does now", () => {
  const card = runCard(run({ steps: [turn, clock] }), NOW);
  expect(card.steps.map((s) => [s.status, s.doneVerb, s.doneTarget, s.elapsedMs])).toEqual([
    ["done", "Chose", "current_time, save_note", 2000],
    ["done", "Ran", "current_time", 1000],
    ["running", "", undefined, undefined],
  ]);
  expect(card.steps[0].text).toBe("I'll look first.");
  expect(card.steps[1].io).toEqual({ input: "current_time {}", output: ["2026-12-01T10:00:02Z", "UTC"] });
  expect(card.steps[2].verb).toBe("Working on the next step");
  expect(runCard(run({ status: "queued", steps: [] }), NOW).steps.map((s) => s.verb)).toEqual(["Waiting for the worker"]);
});

it("moves the live row below a step that lands", () => {
  const before = runCard(run({ steps: [turn] }), NOW).steps.at(-1)!.id;
  const after = runCard(run({ steps: [turn, clock] }), NOW).steps.map((s) => s.id);
  expect(after.at(-1)).not.toBe(before);
  expect(after).not.toContain(before);
});

it("counts the time the model and tools took, not the time a person took to decide", () => {
  const steps = [turn, clock, decided("approved"), { ...note, output: { ...note.output, output: "Saved." } }, answer];
  expect(runCard(run({ status: "completed", steps }), NOW).elapsedMs).toBe(2000 + 1000 + 1000 + 4000);
  // A running run's clock runs on from its last step's end.
  expect(runCard(run({ status: "running", steps: [turn] }), NOW).elapsedMs).toBe(2000 + 8000);
  expect(runCard(run({ status: "queued", steps: [turn] }), NOW).elapsedMs).toBe(2000);
});

it("asks about the waiting call with its sentence and its arguments", () => {
  const card = runCard(run({ status: "waiting", approval_label: "1.2", awaiting: 'Save a note: "Total: 12.50"', steps: [turn, clock] }), NOW);
  const waiting = card.steps.at(-1)!;
  expect(waiting).toMatchObject({ id: "approval 1.2", status: "waiting", doneTarget: "save_note" });
  expect(waiting.change?.summary).toBe('Save a note: "Total: 12.50"');
  expect(waiting.change?.files).toEqual([
    {
      path: "save_note",
      status: "modified",
      lines: [
        { type: "ctx", text: "{" },
        { type: "ctx", text: '  "text": "Total: 12.50"' },
        { type: "ctx", text: "}" },
      ],
    },
  ]);
});

it("keeps a decided call's row where it waited, with the decision and the note", () => {
  const approved = runCard(run({ status: "running", steps: [turn, clock, decided("approved", { awaiting: "Save a note" })] }), NOW);
  expect(approved.steps[2]).toMatchObject({ id: "approval 1.2", status: "done", doneVerb: "Approved" });
  expect(approved.steps[2].change).toMatchObject({ summary: "Save a note", outcome: { decision: "approved" } });

  const sentBack = runCard(run({ status: "running", steps: [turn, clock, decided("rejected", { reason: "Not yet" }), note] }), NOW);
  expect(sentBack.steps.map((s) => s.id)).toEqual(["model turn 1", "tool 1.1 current_time", "approval 1.2", "next 4"]);
  expect(sentBack.steps[2]).toMatchObject({ status: "rejected", change: { outcome: { decision: "rejected", reason: "Not yet" } } });

  const old = runCard(run({ status: "running", steps: [turn, clock, decided("rejected"), note] }), NOW).steps[2];
  expect(old.change).toMatchObject({ summary: "The agent asked to run save_note.", outcome: { reason: "no reason given" } });
});

it("ends a run with its answer, or with why it stopped", () => {
  expect(runCard(run({ status: "running" }), NOW).result).toBeUndefined();
  expect(runCard(run({ status: "completed", answer: " 12.50 \n", steps: [turn, answer] }), NOW).result).toEqual({ summary: "12.50", files: [] });
  expect(runCard(run({ status: "completed", answer: null }), NOW).result?.summary).toBe("The agent answered with nothing.");
  expect(runCard(run({ status: "failed", error: "The agent used its 8 turns without answering." }), NOW).result?.summary).toBe(
    "The agent used its 8 turns without answering.",
  );
  expect(runCard(run({ status: "cancelled" }), NOW).result?.summary).toBe("Cancelled.");
  expect(runCard(run({ status: "interrupted" }), NOW).result?.summary).toBe("The run stopped part-way.");
  // The answer is in the result, so the last turn doesn't repeat it.
  expect(runCard(run({ status: "completed", steps: [turn, answer] }), NOW).steps[1]).toMatchObject({ doneVerb: "Answered", text: undefined });
});

it("titles the card with the input's first line, or its images", () => {
  expect(runTask({ input: "  Read the receipt\nand total it", attachments: [] })).toBe("Read the receipt");
  expect(runTask({ input: "x".repeat(200), attachments: [] })).toHaveLength(140);
  const image = { id: "f1", filename: "a.png", url: "/a.png" } as AgentRunDetail["attachments"][number];
  expect(runTask({ input: "", attachments: [image] })).toBe("One image");
  expect(runTask({ input: " ", attachments: [image, image] })).toBe("2 images");
});
