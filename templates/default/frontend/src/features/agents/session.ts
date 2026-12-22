import type { AgentTimelineRun, AgentTimelineSpan } from "@/components/pui/agent-timeline/agent-timeline";
import type { AiChatMessage } from "@/components/pui/blocks/ai-chat/ai-chat";
import { runReply } from "./chat";
import { canCancel } from "./runs";
import type { AgentSession, AgentSessionCall, AgentSessionRun, AgentStep, AgentUsage } from "./types";

/** The session id of a session not started yet: its first message starts it. */
export const NEW_SESSION = "new";

export type SpanKind = "turn" | "model" | "tool" | "approval";
export type SpanState = "running" | "waiting" | "ok" | "failed" | "stopped";

/** A span of a session's trace: a turn (one run), a model turn in it, and under that each call
 * it asked for, after the call's approval when it needed one. */
export type TraceSpan = {
  /** Kept while the span changes: a waited-for approval keeps its id once decided. */
  id: string;
  kind: SpanKind;
  label: string;
  run: AgentSessionRun;
  /** Its journal step; null for a turn, and for an approval still awaited. */
  step: AgentStep | null;
  /** A model turn's request; null when the step names none (steps from before it was kept). */
  call: AgentSessionCall | null;
  start: string;
  /** Null while it goes on. */
  end: string | null;
  state: SpanState;
  children: TraceSpan[];
};

const TURN_STATE: Record<string, SpanState> = {
  queued: "running",
  running: "running",
  waiting: "waiting",
  completed: "ok",
  failed: "failed",
};

/** Each of the session's turns, in order, with the spans in it. */
export function sessionTrace(session: AgentSession): TraceSpan[] {
  const calls = new Map(session.calls.map((call) => [call.id, call]));
  return session.runs.map((run) => {
    const named = new Map(run.steps.map((step) => [step.name, step]));
    const span = (step: AgentStep | null, fields: Omit<TraceSpan, "run" | "step" | "children">): TraceSpan => ({ ...fields, run, step, children: [] });
    const turn = span(null, {
      id: `turn:${run.id}`,
      kind: "turn",
      label: `Turn ${run.seq}`,
      call: null,
      start: run.created_at,
      // A turn stopped part-way has no finish: it lasted till its job stopped.
      end: run.finished_at ?? (ongoing(run) ? null : run.updated_at),
      state: run.resumable ? "stopped" : (TURN_STATE[run.status] ?? "stopped"),
    });
    for (let n = 1; ; n++) {
      const said = named.get(`model turn ${n}`);
      if (said?.kind !== "model") break;
      const model = span(said, {
        id: `${run.id}:${said.name}`,
        kind: "model",
        label: `Model turn ${n}`,
        call: (said.output.call_id && calls.get(said.output.call_id)) || null,
        start: said.started_at,
        end: said.finished_at,
        state: "ok",
      });
      said.output.calls.forEach((call, index) => {
        const label = `${n}.${index + 1}`;
        const decided = named.get(`approval ${label}`);
        const rejected = decided?.kind === "approval" && decided.output.decision === "rejected";
        if (decided?.kind === "approval") {
          const approved = !rejected;
          model.children.push(
            span(decided, {
              id: `${run.id}:approval ${label}`,
              kind: "approval",
              label: approved ? "Approved" : "Rejected",
              call: null,
              start: said.finished_at,
              end: decided.finished_at,
              state: approved ? "ok" : "failed",
            }),
          );
        } else if (run.status === "waiting" && run.approval_label === label) {
          model.children.push(
            span(null, {
              id: `${run.id}:approval ${label}`,
              kind: "approval",
              label: "Awaiting approval",
              call: null,
              start: said.finished_at,
              end: null,
              state: "waiting",
            }),
          );
        }
        const ran = named.get(`tool ${label} ${call.name}`.slice(0, 120));
        if (ran?.kind === "tool") {
          // A rejected call never ran; an unknown tool or bad arguments failed.
          const state: SpanState = rejected ? "stopped" : ran.output.ran === false ? "failed" : "ok";
          model.children.push(
            span(ran, { id: `${run.id}:${ran.name}`, kind: "tool", label: call.name, call: null, start: ran.started_at, end: ran.finished_at, state }),
          );
        }
      });
      turn.children.push(model);
    }
    return turn;
  });
}

/** Every span of `trace`, depth first: each before what it holds. */
export function spansOf(trace: TraceSpan[]): TraceSpan[] {
  return trace.flatMap((span) => [span, ...spansOf(span.children)]);
}

/** What the requests in `calls` used; `cost_usd` null once any is unpriced. */
export function usageOf(calls: AgentSessionCall[]): AgentUsage {
  return {
    calls: calls.length,
    input_tokens: calls.reduce((sum, call) => sum + call.input_tokens, 0),
    output_tokens: calls.reduce((sum, call) => sum + call.output_tokens, 0),
    cost_usd: calls.some((call) => call.cost_usd === null) ? null : calls.reduce((sum, call) => sum + (call.cost_usd ?? 0), 0),
  };
}

/** The longest quiet between two turns the timeline keeps, in seconds: a session that goes
 * on days later shows its turns side by side, not lost on an axis of days. */
export const TURN_GAP = 2;

/** The trace on pui's AgentTimeline: the agent's row, its model turns, calls and waits for an
 * approval, in seconds from the session's start, with the quiet between turns cut to
 * `TURN_GAP`. Turns aren't spans of their own. `startedAt` puts the live clock of a turn still
 * going on the same cut axis. */
export function sessionTimeline(session: AgentSession, trace: TraceSpan[]): AgentTimelineRun {
  const spans: AgentTimelineSpan[] = [];
  let shift = 0; // ms cut from the axis so far
  let end = Date.parse(session.created_at); // where the axis stands, real time
  let startedAt = end;
  for (const turn of trace) {
    const begun = Date.parse(turn.start);
    shift += Math.max(0, begun - end - TURN_GAP * 1000);
    startedAt = Date.parse(session.created_at) + shift;
    const at = (iso: string) => Math.max(0, (Date.parse(iso) - startedAt) / 1000);
    for (const span of spansOf(turn.children)) {
      const times = { id: span.id, agentId: "agent", start: at(span.start), end: span.end === null ? undefined : at(span.end) };
      if (span.kind === "model") {
        const call = span.call;
        spans.push({
          ...times,
          kind: "thinking",
          label: span.label,
          tokens: call ? call.input_tokens + call.output_tokens : undefined,
          cost: call?.cost_usd ?? undefined,
        });
      } else if (span.kind === "tool" && span.step?.kind === "tool") {
        spans.push({
          ...times,
          kind: "tool",
          label: span.label,
          tool: span.label,
          detail: span.step.output.output.slice(0, 160),
          status: span.state === "ok" ? "ok" : "failed",
        });
      } else if (span.kind === "approval") {
        const awaited = span.step?.kind === "approval" ? span.step.output.awaiting : span.run.awaiting;
        spans.push({ ...times, kind: "waiting", label: span.label, detail: awaited ?? undefined, status: span.state === "failed" ? "failed" : "ok" });
      }
    }
    end = Math.max(begun, turn.end === null ? Date.now() : Date.parse(turn.end));
  }
  return {
    title: session.agent_name,
    agents: [{ id: "agent", name: session.agent_name, model: session.model }],
    spans,
    startedAt,
  };
}

/** The id of the chat message that asks a run's input. */
export const askedId = (runId: string) => `u-${runId}`;

/** Whether a run still goes on (or waits for a person): its reply follows it. */
export const ongoing = (run: Pick<AgentSessionRun, "status">) => canCancel(run.status);

/** The session as AiChat's conversation: each turn's input, then its reply (id = the run's
 * id) once it ended. A turn still going ends the list with its input, which the chat answers
 * by following the run. */
export function sessionMessages(session: AgentSession): AiChatMessage[] {
  return session.runs.flatMap((run) => {
    const asked: AiChatMessage = {
      id: askedId(run.id),
      role: "user",
      content: run.input,
      attachments: run.attachments.map((file) => ({ id: file.id, name: file.filename, size: file.bytes, type: file.content_type, url: file.url })),
    };
    if (ongoing(run)) return [asked];
    const { tools, end } = runReply(run, undefined);
    const reply: AiChatMessage =
      end && "text" in end
        ? { id: run.id, role: "assistant", content: end.text, status: "done", tools, model: run.model }
        : { id: run.id, role: "assistant", content: "", status: "error", error: end?.error ?? "The run stopped.", tools, model: run.model };
    return [asked, reply];
  });
}
