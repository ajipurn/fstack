import type { AgentRunDetail, AgentRunStatus, AgentStep, AgentToolCall } from "../../lib/types";
import type { Tone } from "../../ui";

/** How a run's status reads, in the runs table and on the run's page. */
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

/** The worker is carrying it on. */
export const isMoving = (status: string) => status === "queued" || status === "running";

export const canCancel = (status: string) => isMoving(status) || status === "waiting";

const firstLine = (text: string) => text.trim().split("\n", 1)[0] ?? "";

/** A step in one line: what the model said or called, what a tool answered, what a person decided. */
export function stepSummary(step: AgentStep): string {
  switch (step.kind) {
    case "model": {
      const calls = step.output.calls ?? [];
      return calls.length ? `Calls ${calls.map((call) => call.name).join(", ")}` : firstLine(step.output.text ?? "");
    }
    case "tool":
      return firstLine(String(step.output.output ?? ""));
    case "approval":
      return step.output.decision === "approved" ? "Approved" : "Rejected";
  }
}

/** The call a waiting run asks about: its `approval_label` is "<turn>.<call>", both from 1. */
export function pendingCall(run: Pick<AgentRunDetail, "approval_label" | "steps">): AgentToolCall | undefined {
  const match = /^(\d+)\.(\d+)$/.exec(run.approval_label ?? "");
  if (!match) return undefined;
  const turn = run.steps.find((step) => step.name === `model turn ${match[1]}`);
  return turn?.kind === "model" ? turn.output.calls?.[Number(match[2]) - 1] : undefined;
}
