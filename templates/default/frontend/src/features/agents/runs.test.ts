import { expect, it } from "vitest";
import { canCancel, isMoving, liveStatus, pendingCall, RUN_STATUS, runStatus, stepSummary } from "./runs";
import type { AgentRunDetail, AgentRunStatus, AgentStep } from "./types";

const STATUSES: AgentRunStatus[] = ["queued", "running", "waiting", "completed", "failed", "cancelled", "interrupted"];
const at = { started_at: "2026-12-01T10:00:00Z", finished_at: "2026-12-01T10:00:02Z" };

const turn: AgentStep = {
  ...at,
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

it("labels every status with a tone, and one it doesn't know as it is", () => {
  expect(Object.keys(RUN_STATUS).sort()).toEqual([...STATUSES].sort());
  for (const status of STATUSES) expect(runStatus(status).label).not.toBe("");
  expect(runStatus("waiting")).toEqual({ label: "Needs approval", tone: "warn" });
  expect(runStatus("completed").tone).toBe("ok");
  expect(runStatus("failed").tone).toBe("danger");
  expect(runStatus("paused")).toEqual({ label: "paused", tone: "neutral" });
});

it("follows queued and running runs, and cancels a waiting one too", () => {
  expect(STATUSES.filter(isMoving)).toEqual(["queued", "running"]);
  expect(STATUSES.filter(canCancel)).toEqual(["queued", "running", "waiting"]);
});

it("sums a step up in one line", () => {
  expect(stepSummary(turn)).toBe("Calls current_time, save_note");
  expect(stepSummary({ ...at, name: "model turn 2", kind: "model", output: { text: "The total is 12.50.\nThanks.", calls: [] } })).toBe(
    "The total is 12.50.",
  );
  expect(
    stepSummary({ ...at, name: "tool 1.2 save_note", kind: "tool", output: { name: "save_note", arguments: {}, output: "Saved note 1a2b3c4d." } }),
  ).toBe("Saved note 1a2b3c4d.");
  expect(stepSummary({ ...at, name: "approval 1.2", kind: "approval", output: { decision: "rejected", by: "dashboard" } })).toBe("Rejected");
});

it("finds the call a waiting run asks about", () => {
  expect(pendingCall({ approval_label: "1.2", steps: [turn] })?.name).toBe("save_note");
  expect(pendingCall({ approval_label: "2.1", steps: [turn] })).toBeUndefined();
  expect(pendingCall({ approval_label: null, steps: [turn] })).toBeUndefined();
});

const approval: AgentStep = {
  started_at: "2026-12-01T10:00:02Z",
  finished_at: "2026-12-01T10:00:05Z",
  name: "approval 1.2",
  kind: "approval",
  output: { decision: "rejected", by: "dashboard" },
};

function run(over: Partial<AgentRunDetail>): AgentRunDetail {
  return {
    id: "r1", agent_id: "a1", agent_name: "Support triage", input: "Hi", status: "running", model: "m", turns: 1, error: null,
    approval_label: null, awaiting: null, job_id: "j1", job_status: "running", resumable: false,
    created_at: "2026-12-01T09:59:58Z", finished_at: null, answer: null, provider: "OpenAI", prompt_key: "agent", prompt_version: 1,
    steps: [turn], notes: [], usage: { calls: 1, input_tokens: 1, output_tokens: 1, cost_usd: 0 }, attachments: [],
    ...over,
  };
}

it("shows a run in pui's AgentStatus with a state for every status, never its demo", () => {
  for (const status of STATUSES) expect(liveStatus(run({ status })).status).toBeDefined();
  expect(liveStatus(run({ status: "interrupted" })).status).toBe("paused");
  expect(liveStatus(run({ status: "cancelled" })).status).toBe("stopped");
});

it("follows a moving run with a live step from the last one's end", () => {
  const live = liveStatus(run({ status: "running" }));
  expect(live.status).toBe("working");
  expect(live.startedAt).toBe(Date.parse("2026-12-01T09:59:58Z"));
  expect(live.steps?.map((s) => [s.label, s.status, s.durationMs])).toEqual([
    ["model turn 1 · Calls current_time, save_note", "done", 2000],
    ["Working on the next step", "active", undefined],
  ]);
  expect(live.steps?.at(-1)?.startedAt).toBe(Date.parse(at.finished_at));
});

it("asks for approval with the call it waits on, and skips a rejected call", () => {
  const waiting = liveStatus(run({ status: "waiting", awaiting: 'Save a note: "Total: 12.50"', steps: [turn, approval] }));
  expect(waiting.status).toBe("needs-input");
  expect(waiting.activity?.label).toBe('Save a note: "Total: 12.50"');
  expect(waiting.steps?.map((s) => s.status)).toEqual(["done", "skipped", "waiting"]);
  const done = liveStatus(run({ status: "completed", finished_at: "2026-12-01T10:00:09Z" }));
  expect(done.endedAt).toBe(Date.parse("2026-12-01T10:00:09Z"));
  expect(done.steps).toHaveLength(1);
});
