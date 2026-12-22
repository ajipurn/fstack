import type { ChatStreamEvent, ChatTool } from "@/components/pui/blocks/ai-chat/ai-chat";
import type { AgentRunDetail, AgentStep } from "./types";

/** What a run shows in pui's AiChat as it stands: its tool calls and approvals as chips, a
 * status line while it waits for the worker or works, and once it ends, its answer or why
 * it didn't finish. */
export type RunReply = {
  tools: ChatTool[];
  status: string | null;
  end: { text: string } | { error: string } | null;
};

/** The n-th approval of a run is one chip from the moment it waits to the decision. */
const approvalId = (n: number) => `approval-${n}`;

function toolChip(step: Extract<AgentStep, { kind: "tool" }>): ChatTool {
  return {
    id: step.name,
    label: `Running ${step.output.name}`,
    doneLabel: `Ran ${step.output.name}`,
    status: "done",
    input: JSON.stringify(step.output.arguments, null, 2),
    output: step.output.output,
  };
}

/** What a reply reads of its run. */
export type RunShown = Pick<AgentRunDetail, "steps" | "status" | "awaiting" | "approval_label" | "answer" | "error">;

export function runReply(run: RunShown, workerOnline: boolean | undefined): RunReply {
  const tools: ChatTool[] = [];
  let approvals = 0;
  for (const step of run.steps) {
    if (step.kind === "tool") tools.push(toolChip(step));
    if (step.kind === "approval") {
      const asked = step.output.awaiting ?? "A tool call";
      const approved = step.output.decision === "approved";
      tools.push({
        id: approvalId(approvals++),
        label: asked,
        doneLabel: approved ? `Approved: ${asked}` : `Denied: ${asked}`,
        status: approved ? "done" : "error",
        summary: step.output.reason,
      });
    }
  }
  if (run.status === "waiting") {
    tools.push({ id: approvalId(approvals), label: run.awaiting ?? run.approval_label ?? "A tool call", status: "approval" });
  }
  const status =
    run.status === "queued"
      ? workerOnline === false
        ? "The worker is offline: runs wait in the queue until it starts (uv run tasks.py worker)."
        : "Waiting for the worker"
      : run.status === "running"
        ? "Working on the next step"
        : null;
  const end =
    run.status === "completed"
      ? { text: run.answer?.trim() || "The agent answered with nothing." }
      : run.status === "cancelled"
        ? { error: run.error ?? "Cancelled." }
        : run.status === "failed" || run.status === "interrupted"
          ? { error: run.error ?? "The run stopped part-way." }
          : null;
  return { tools, status, end };
}

/** The events that turn `was` into `now`: chips that are new or changed, the status line when
 * it changes, and the end once there is one. */
export function* changes(was: RunReply | null, now: RunReply): Generator<ChatStreamEvent> {
  const before = new Map((was?.tools ?? []).map((tool) => [tool.id, JSON.stringify(tool)]));
  for (const tool of now.tools) if (before.get(tool.id) !== JSON.stringify(tool)) yield { type: "tool", tool };
  if ((was?.status ?? null) !== now.status) yield { type: "status", text: now.status };
  if (now.end && "text" in now.end) yield { type: "text", delta: now.end.text };
  if (now.end && "error" in now.end) yield { type: "error", message: now.end.error };
}

/** The session an agent's chat talks to: the replies that were its completed turns, in order
 * (what the agent reads next), and the cancel of a turn that was stopped, which the next
 * message waits for. */
export type ChatSession = { id: string; completed: string[]; settling?: Promise<unknown> };

/** Whether a message after the replies `before` (their ids, in order) goes on in `session`:
 * all of the session's completed turns are on screen, and no other turn of it. Replies that
 * aren't its completed turns (from before it started, or turns that failed or stopped) don't
 * count. A retry or an edit of one of its turns leaves the session behind: that message
 * starts a new one. */
export function continues(session: ChatSession | null, before: string[]): session is ChatSession {
  if (!session) return false;
  const kept = before.filter((id) => session.completed.includes(id));
  return kept.length === session.completed.length && kept.every((id, i) => id === session.completed[i]);
}

/** Waits `ms`, or rejects as soon as `signal` aborts. */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", stop, { once: true });
  });
}
