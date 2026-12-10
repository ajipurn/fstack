import { Sparkles, ThumbsDown, ThumbsUp, Wrench } from "@gravity-ui/icons";
import type { AgentStatusProps, AgentStep as LiveStep } from "pui/agent-status";
import type { Tone } from "../../ui";
import type { AgentRunDetail, AgentRunStatus, AgentStep, AgentToolCall } from "./types";

export const RUN_STATUS: Record<AgentRunStatus, { label: string; tone: Tone }> = {
  queued: { label: "Queued", tone: "neutral" },
  running: { label: "Running", tone: "info" },
  waiting: { label: "Needs approval", tone: "warn" },
  completed: { label: "Completed", tone: "ok" },
  failed: { label: "Failed", tone: "danger" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  interrupted: { label: "Interrupted", tone: "warn" },
};

/** A status this dashboard doesn't know yet reads as it is. */
export function runStatus(status: string): { label: string; tone: Tone } {
  return RUN_STATUS[status as AgentRunStatus] ?? { label: status, tone: "neutral" };
}

export const isMoving = (status: string) => status === "queued" || status === "running";

export const canCancel = (status: string) => isMoving(status) || status === "waiting";

const firstLine = (text: string) => text.trim().split("\n", 1)[0];

export function stepSummary(step: AgentStep): string {
  switch (step.kind) {
    case "model": {
      const { calls, text } = step.output;
      return calls.length ? `Calls ${calls.map((call) => call.name).join(", ")}` : firstLine(text);
    }
    case "tool":
      return firstLine(step.output.output);
    case "approval":
      return step.output.decision === "approved" ? "Approved" : "Rejected";
  }
}

/** The call a waiting run asks about: its `approval_label` is "<turn>.<call>", both from 1. */
export function pendingCall(run: Pick<AgentRunDetail, "approval_label" | "steps">): AgentToolCall | undefined {
  const match = /^(\d+)\.(\d+)$/.exec(run.approval_label ?? "");
  if (!match) return undefined;
  const turn = run.steps.find((step) => step.name === `model turn ${match[1]}`);
  return turn?.kind === "model" ? turn.output.calls[Number(match[2]) - 1] : undefined;
}

const LIVE: Record<AgentRunStatus, NonNullable<AgentStatusProps["status"]>> = {
  queued: "working",
  running: "working",
  waiting: "needs-input",
  completed: "done",
  failed: "failed",
  cancelled: "stopped",
  interrupted: "paused",
};

const ACTIVITY: Partial<Record<AgentRunStatus, string>> = { queued: "Queued for the worker", running: "Working on the next step" };

function stepIcon(step: AgentStep) {
  if (step.kind === "approval") return step.output.decision === "approved" ? ThumbsUp : ThumbsDown;
  return step.kind === "model" ? Sparkles : Wrench;
}

function liveStep(step: AgentStep): LiveStep {
  const rejected = step.kind === "approval" && step.output.decision === "rejected";
  return {
    id: step.name,
    label: `${step.name} · ${stepSummary(step)}`,
    icon: stepIcon(step),
    status: rejected ? "skipped" : "done",
    durationMs: step.kind === "approval" ? undefined : Date.parse(step.finished_at) - Date.parse(step.started_at),
  };
}

/** A run as pui's AgentStatus shows it: its state, what it does now, its steps and its clock.
 * Always a `status`: without one, AgentStatus plays its demo run. */
export function liveStatus(run: AgentRunDetail): Pick<AgentStatusProps, "status" | "activity" | "steps" | "startedAt" | "endedAt" | "agent"> {
  const steps = run.steps.map(liveStep);
  const label = run.status === "waiting" ? (run.awaiting ?? "Needs your approval") : ACTIVITY[run.status];
  if (isMoving(run.status)) {
    steps.push({ id: "next", label: label!, status: "active", startedAt: Date.parse(run.steps.at(-1)?.finished_at ?? run.created_at) });
  } else if (run.status === "waiting") {
    steps.push({ id: "approval", label: label!, status: "waiting" });
  }
  return {
    status: LIVE[run.status] ?? "stopped",
    activity: label ? { label } : undefined,
    steps,
    startedAt: Date.parse(run.created_at),
    endedAt: run.finished_at ? Date.parse(run.finished_at) : undefined,
    agent: { name: run.agent_name },
  };
}
