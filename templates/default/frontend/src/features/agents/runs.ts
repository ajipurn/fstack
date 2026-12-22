import type { AgentRunState, ChangedFile, RunResult, RunStatus, RunStep } from "@/components/pui/blocks/agent-run/agent-run";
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

const CARD: Record<AgentRunStatus, RunStatus> = {
  queued: "working",
  running: "working",
  waiting: "waiting",
  completed: "done",
  failed: "failed",
  cancelled: "stopped",
  interrupted: "stopped",
};

/** The call an approval or tool step is about: "<turn>.<call>", both from 1. */
export function callAt(steps: AgentStep[], label: string): AgentToolCall | undefined {
  const match = /^(\d+)\.(\d+)$/.exec(label);
  if (!match) return undefined;
  const turn = steps.find((step) => step.name === `model turn ${match[1]}`);
  return turn?.kind === "model" ? turn.output.calls[Number(match[2]) - 1] : undefined;
}

/** "approval 1.2" and "tool 1.2 save_note" → "1.2". */
const labelOf = (step: AgentStep) => step.name.split(" ")[1] ?? "";

const took = (step: AgentStep) => Date.parse(step.finished_at) - Date.parse(step.started_at);

/** A call's arguments as the one file a change shows: a tab named after the tool. */
function callFile(call: AgentToolCall): ChangedFile {
  const lines = JSON.stringify(call.arguments, null, 2).split("\n");
  return { path: call.name, status: "modified", lines: lines.map((text) => ({ type: "ctx", text })) };
}

function approvalStep(steps: AgentStep[], step: Extract<AgentStep, { kind: "approval" }>): RunStep {
  const label = labelOf(step);
  const call = callAt(steps, label);
  const { decision, reason, awaiting } = step.output;
  return {
    id: step.name,
    mark: "review",
    verb: "Review",
    doneVerb: "Approved",
    doneTarget: call?.name,
    status: decision === "approved" ? "done" : "rejected",
    change: {
      id: label,
      summary: awaiting ?? `The agent asked to run ${call?.name ?? "a tool"}.`,
      files: call ? [callFile(call)] : [],
      outcome: decision === "approved" ? { decision } : { decision, reason: reason || "no reason given" },
    },
  };
}

function cardStep(steps: AgentStep[], step: AgentStep): RunStep {
  switch (step.kind) {
    case "model": {
      const { calls, text } = step.output;
      return {
        id: step.name,
        mark: "think",
        verb: "Thinking",
        doneVerb: calls.length ? "Chose" : "Answered",
        doneTarget: calls.map((call) => call.name).join(", ") || undefined,
        status: "done",
        elapsedMs: took(step),
        // The last turn's text is the answer, which the result shows.
        text: calls.length ? text.trim() || undefined : undefined,
      };
    }
    case "tool": {
      const { name, arguments: args, output } = step.output;
      return {
        id: step.name,
        mark: "terminal",
        verb: "Running",
        doneVerb: "Ran",
        doneTarget: name,
        status: "done",
        elapsedMs: took(step),
        io: { input: `${name} ${JSON.stringify(args)}`, output: output.split("\n") },
      };
    }
    case "approval":
      return approvalStep(steps, step);
  }
}

function cardResult(run: AgentRunDetail): RunResult | undefined {
  switch (run.status) {
    case "completed":
      return { summary: run.answer?.trim() || "The agent answered with nothing.", files: [] };
    case "cancelled":
      return { summary: run.error ?? "Cancelled.", files: [] };
    case "failed":
    case "interrupted":
      return { summary: run.error ?? "The run stopped part-way.", files: [] };
    default:
      return undefined;
  }
}

/** A run as pui's AgentRun card shows it, at `now` (epoch ms). Its clock counts the time
 * the model and the tools took, not the time a person took to decide. A rejected call's
 * tool step is left out: its approval step already says it was sent back. */
export function runCard(run: AgentRunDetail, now: number): AgentRunState {
  const rejected = new Set(
    run.steps.filter((step) => step.kind === "approval" && step.output.decision === "rejected").map(labelOf),
  );
  const steps = run.steps
    .filter((step) => !(step.kind === "tool" && rejected.has(labelOf(step))))
    .map((step) => cardStep(run.steps, step));
  if (run.status === "waiting" && run.approval_label) {
    const call = callAt(run.steps, run.approval_label);
    steps.push({
      id: `approval ${run.approval_label}`,
      mark: "review",
      verb: "Review",
      doneVerb: "Approved",
      doneTarget: call?.name,
      status: "waiting",
      change: {
        id: run.approval_label,
        summary: run.awaiting ?? `The agent asks to run ${call?.name ?? "a tool"}.`,
        files: call ? [callFile(call)] : [],
      },
    });
  }
  if (isMoving(run.status)) {
    // A new id once a step lands, so the live row leaves and comes back after it.
    steps.push({
      id: `next ${run.steps.length}`,
      mark: "think",
      verb: run.status === "queued" ? "Waiting for the worker" : "Working on the next step",
      doneVerb: "",
      status: "running",
    });
  }
  const worked = run.steps.reduce((sum, step) => (step.kind === "approval" ? sum : sum + took(step)), 0);
  const since = Date.parse(run.steps.at(-1)?.finished_at ?? run.created_at);
  return {
    status: CARD[run.status] ?? "stopped",
    elapsedMs: worked + (run.status === "running" ? Math.max(0, now - since) : 0),
    steps,
    result: cardResult(run),
  };
}

/** What the agent was asked, as the card's title: the input's first line. */
export function runTask(run: Pick<AgentRunDetail, "input" | "attachments">): string {
  const line = run.input.trim().split("\n", 1)[0];
  if (!line) return run.attachments.length === 1 ? "One image" : `${run.attachments.length} images`;
  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
}
