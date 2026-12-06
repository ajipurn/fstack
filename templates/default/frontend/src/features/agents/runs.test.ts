import { expect, it } from "vitest";
import type { AgentRunStatus, AgentStep } from "../../lib/types";
import { canCancel, isMoving, pendingCall, RUN_STATUS, runStatus, stepSummary } from "./runs";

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
