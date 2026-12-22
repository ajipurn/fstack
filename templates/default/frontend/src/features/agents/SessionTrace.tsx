import { ButtonLink } from "@/components/pui/button/button";
import type { ReactNode } from "react";
import { dateTime, ms, tokens, usd } from "../../lib/format";
import { useCall } from "../../lib/hooks";
import { Chip, CodeBlock, Dot, Empty, Panel, type Tone } from "../../ui";
import { usageOf, type SpanKind, type SpanState, type TraceSpan } from "./session";
import type { AgentSession } from "./types";

const STATE: Record<SpanState, { label: string; tone: Tone }> = {
  running: { label: "Running", tone: "info" },
  waiting: { label: "Waiting", tone: "warn" },
  ok: { label: "Completed", tone: "ok" },
  failed: { label: "Failed", tone: "danger" },
  stopped: { label: "Stopped", tone: "neutral" },
};

const KIND: Record<SpanKind, string> = { turn: "Turn", model: "Model turn", tool: "Tool call", approval: "Approval" };

/** How long a span took, or "…" while it goes on. */
function took(span: TraceSpan): string {
  return span.end === null ? "…" : ms(Date.parse(span.end) - Date.parse(span.start));
}

/** The session's turns and what happened in each, as a tree to pick a span from. */
export function TracePanel({ trace, selected, onSelect }: { trace: TraceSpan[]; selected: string | null; onSelect: (id: string) => void }) {
  return (
    <Panel title="Trace" className="flex min-h-0 flex-col" bodyClassName="min-h-0 flex-1 overflow-auto py-1">
      {trace.length ? (
        <ul role="list" aria-label="Trace">
          <TraceRows spans={trace} depth={0} selected={selected} onSelect={onSelect} />
        </ul>
      ) : (
        <Empty title="No turns yet">Send the first message to start the session.</Empty>
      )}
    </Panel>
  );
}

function TraceRows({ spans, depth, selected, onSelect }: { spans: TraceSpan[]; depth: number; selected: string | null; onSelect: (id: string) => void }) {
  return spans.map((span) => (
    <li key={span.id}>
      <button
        type="button"
        className="trace-row"
        aria-current={span.id === selected || undefined}
        style={{ paddingLeft: `calc(${depth} * 1.25rem + 0.75rem)` }}
        onClick={() => onSelect(span.id)}
      >
        <Dot tone={STATE[span.state].tone} pulse={span.state === "running"} />
        <span className={span.kind === "turn" ? "truncate font-medium" : "truncate"}>{span.label}</span>
        {span.kind === "tool" && <span className="mono truncate text-2xs text-faint">tool</span>}
        <span className="ml-auto shrink-0 text-xs text-muted tabular-nums">{took(span)}</span>
      </button>
      {span.children.length > 0 && (
        <ul role="list">
          <TraceRows spans={span.children} depth={depth + 1} selected={selected} onSelect={onSelect} />
        </ul>
      )}
    </li>
  ));
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-muted">{label}</div>
      <div className="truncate text-sm">{children}</div>
    </div>
  );
}

const json = (value: unknown) => JSON.stringify(value, null, 2);

/** What a span holds: its times and state, and what it was about (an input and answer, a
 * model's text and calls with its request, a call's arguments and output, a decision). */
export function SpanDetail({ span, session }: { span: TraceSpan | null; session: AgentSession | null }) {
  if (!span || !session) {
    return (
      <Panel title="Details" className="flex min-h-0 flex-col" bodyClassName="min-h-0 flex-1 overflow-auto">
        <Empty title="Nothing picked">Pick a span in the trace or on the timeline.</Empty>
      </Panel>
    );
  }
  const state = STATE[span.state];
  return (
    <Panel title={span.label} className="flex min-h-0 flex-col" bodyClassName="min-h-0 flex-1 space-y-4 overflow-auto p-4">
      <div className="grid grid-cols-2 gap-x-3 gap-y-3">
        <Field label="Span type">{KIND[span.kind]}</Field>
        <Field label="Status">
          <Chip tone={state.tone}>{state.label}</Chip>
        </Field>
        <Field label="Started">{dateTime(span.start)}</Field>
        <Field label="Ended">{span.end ? dateTime(span.end) : "—"}</Field>
        <Field label="Duration">{took(span)}</Field>
        <KindFields span={span} session={session} />
      </div>
      <KindBody span={span} />
    </Panel>
  );
}

function KindFields({ span, session }: { span: TraceSpan; session: AgentSession }) {
  if (span.kind === "turn") {
    const usage = usageOf(session.calls.filter((call) => call.run_id === span.run.id));
    return (
      <>
        <Field label="Model turns">{span.run.turns}</Field>
        <Field label="Tokens">{tokens(usage.input_tokens + usage.output_tokens)}</Field>
        <Field label="Cost">{usage.cost_usd === null ? "unpriced" : usd(usage.cost_usd, { precise: true })}</Field>
        <Field label="Requests">{usage.calls}</Field>
      </>
    );
  }
  if (span.kind === "model") {
    const call = span.call;
    return (
      <>
        <Field label="Model">
          <span className="mono text-xs">{span.run.model}</span>
        </Field>
        <Field label="Tokens in · out">{call ? `${tokens(call.input_tokens)} · ${tokens(call.output_tokens)}` : "—"}</Field>
        <Field label="Cost">{!call ? "—" : call.cost_usd === null ? "unpriced" : usd(call.cost_usd, { precise: true })}</Field>
        <Field label="Latency">{call ? ms(call.latency_ms) : "—"}</Field>
      </>
    );
  }
  if (span.kind === "approval" && span.step?.kind === "approval") {
    return <Field label="Decided by">{span.step.output.by}</Field>;
  }
  return null;
}

function KindBody({ span }: { span: TraceSpan }) {
  const { run, step } = span;
  if (span.kind === "turn") {
    return (
      <>
        <CodeBlock title="Input" text={run.input || "(images only)"} />
        {run.answer !== null && <CodeBlock title="Answer" tone="ok" text={run.answer} />}
        {run.error && <CodeBlock title="Error" tone="danger" text={run.error} />}
        <ButtonLink size="sm" variant="secondary" href={`/agents/${run.agent_id}/runs/${run.id}`}>
          Open run
        </ButtonLink>
      </>
    );
  }
  if (step?.kind === "model") {
    return (
      <>
        {step.output.text && <CodeBlock title="Text" text={step.output.text} />}
        {step.output.calls.length > 0 && <CodeBlock title="Tool calls" text={json(step.output.calls)} />}
        {span.call && <CallPayloads callId={span.call.id} />}
      </>
    );
  }
  if (step?.kind === "tool") {
    return (
      <>
        <CodeBlock title="Arguments" text={json(step.output.arguments)} />
        <CodeBlock title="Output" text={step.output.output} />
      </>
    );
  }
  if (span.kind === "approval") {
    const asked = step?.kind === "approval" ? step.output.awaiting : run.awaiting;
    const reason = step?.kind === "approval" ? step.output.reason : undefined;
    return (
      <>
        {asked && <CodeBlock title="Action" text={asked} />}
        {reason && <CodeBlock title="Their note" text={reason} />}
      </>
    );
  }
  return null;
}

/** The request a model turn sent and what came back, when the API logs payloads
 * (APP_LOG_LLM_PAYLOADS). */
function CallPayloads({ callId }: { callId: string }) {
  const call = useCall(callId);
  if (!call.data) return null;
  const { request, response } = call.data;
  if (!request && !response) {
    return <p className="text-xs text-muted">Requests aren't logged here: set APP_LOG_LLM_PAYLOADS to keep them.</p>;
  }
  return (
    <>
      {request && <CodeBlock title="Request" text={json(request)} />}
      {response && <CodeBlock title="Response" text={response} />}
    </>
  );
}
