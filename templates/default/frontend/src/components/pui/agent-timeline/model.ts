import type { ReactNode } from "react";

export type SpanKind = "thinking" | "tool" | "waiting";

export interface AgentTimelineAgent {
  id: string;
  name: string;
  model?: string;
  role?: string;
  /** Any CSS colour. Defaults to neutral for the first agent and --series-1 to --series-4 after it. */
  color?: string;
  mark?: ReactNode;
  /** Blended USD per million tokens, used for cost. */
  price?: number;
}

export type AgentTimelineTool = string | { name: string; mark: ReactNode };

export interface AgentTimelineSpan {
  id?: string;
  agentId: string;
  kind: SpanKind;
  /** Seconds from the start of the run. */
  start: number;
  /** Leave out while the span is open in a live run. */
  end?: number;
  label: string;
  detail?: string;
  tool?: AgentTimelineTool;
  tokens?: number;
  cost?: number;
  status?: "ok" | "failed";
  retry?: boolean;
}

export interface AgentTimelineHandoff {
  from: string;
  to: string;
  at: number;
  label?: string;
}

export interface AgentTimelineRun {
  title?: string;
  agents: AgentTimelineAgent[];
  spans: AgentTimelineSpan[];
  handoffs?: AgentTimelineHandoff[];
  duration?: number;
  /** Epoch ms the live clock counts from. */
  startedAt?: number;
}

/** One agent row. */
export interface Row {
  id: string;
  index: number;
  name: string;
  model?: string;
  role?: string;
  /** CSS colour for the dot, the tints and the connectors. */
  color: string;
  mark?: ReactNode;
  price: number;
  spans: Bar[];
}

/** A span after normalizing: sorted into its row, its id fixed and its handoffs attached. */
export interface Bar {
  id: string;
  row: number;
  kind: SpanKind;
  start: number;
  /** null while open in a live run. */
  end: number | null;
  label: string;
  detail?: string;
  toolName?: string;
  toolMark?: ReactNode;
  tokens: number;
  cost?: number;
  failed: boolean;
  retry: boolean;
  /** Handoffs that leave from or land in this span. */
  links: Link[];
  /** The span as passed in, for onSpanSelect. */
  source: AgentTimelineSpan;
}

/**
 * A connector between two rows. "out" drops from the source at `at` and runs into the target's next span;
 * "in" leaves the end of the source's last span and rises into the target at `at`.
 */
export interface Link {
  index: number;
  from: number;
  to: number;
  at: number;
  label?: string;
  shape: "out" | "in";
  /** Time where the elbow starts and ends. */
  x0: number;
  x1: number;
  source: Bar | null;
  target: Bar | null;
}

export interface Model {
  rows: Row[];
  bars: Bar[];
  byId: Map<string, Bar>;
  links: Link[];
  /** The end of the data: the last span end or handoff. */
  end: number;
  /** Seconds of real work (thinking and tool calls), for the speedup. */
  work: number;
}

const SERIES = 4;

function rowColor(agent: AgentTimelineAgent, index: number) {
  if (agent.color) return agent.color;
  return index === 0 ? "var(--at-secondary)" : `var(--at-series-${((index - 1) % SERIES) + 1})`;
}

/** Normalizes the run once per data change: rows in agent order, spans sorted, connector shapes inferred. */
export function normalize(agents: AgentTimelineAgent[], spans: AgentTimelineSpan[], handoffs: AgentTimelineHandoff[]): Model {
  const rows: Row[] = agents.map((a, index) => ({
    id: a.id,
    index,
    name: a.name,
    model: a.model,
    role: a.role,
    color: rowColor(a, index),
    mark: a.mark,
    price: a.price ?? 0,
    spans: [],
  }));
  const rowOf = new Map(rows.map((r) => [r.id, r]));
  for (const s of spans) {
    const row = rowOf.get(s.agentId);
    if (!row) continue;
    const tool = typeof s.tool === "string" ? { name: s.tool, mark: undefined } : s.tool;
    row.spans.push({
      id: s.id ?? "",
      row: row.index,
      kind: s.kind,
      start: s.start,
      end: s.end ?? null,
      label: s.label,
      detail: s.detail,
      toolName: tool?.name,
      toolMark: tool?.mark,
      tokens: s.tokens ?? 0,
      cost: s.cost,
      failed: s.status === "failed",
      retry: !!s.retry,
      links: [],
      source: s,
    });
  }
  const bars: Bar[] = [];
  for (const row of rows) {
    row.spans.sort((a, b) => a.start - b.start);
    for (const bar of row.spans) {
      if (!bar.id) bar.id = `${row.id}-${bars.length}`;
      bars.push(bar);
    }
  }
  const covers = (b: Bar, t: number) => b.start <= t && (b.end === null || t < b.end);
  const links: Link[] = [];
  const sorted = [...handoffs].sort((a, b) => a.at - b.at);
  for (const h of sorted) {
    const from = rowOf.get(h.from);
    const to = rowOf.get(h.to);
    if (!from || !to || from === to) continue;
    const busy = from.spans.find((b) => covers(b, h.at)) ?? null;
    const next = to.spans.find((b) => b.start >= h.at) ?? null;
    let link: Link;
    if (busy && next) {
      link = { index: links.length, from: from.index, to: to.index, at: h.at, label: h.label, shape: "out", x0: h.at, x1: next.start, source: busy, target: next };
    } else {
      const last = [...from.spans].reverse().find((b) => b.end !== null && b.end <= h.at) ?? null;
      const into = to.spans.find((b) => covers(b, h.at)) ?? next;
      link = { index: links.length, from: from.index, to: to.index, at: h.at, label: h.label, shape: "in", x0: last?.end ?? h.at, x1: h.at, source: last, target: into };
    }
    links.push(link);
    link.source?.links.push(link);
    link.target?.links.push(link);
  }
  const end = Math.max(0, ...bars.map((b) => b.end ?? b.start), ...links.map((l) => l.at));
  const work = bars.reduce((sum, b) => sum + (b.kind === "waiting" || b.end === null ? 0 : b.end - b.start), 0);
  return { rows, bars, byId: new Map(bars.map((b) => [b.id, b])), links, end, work };
}

/** End of a span at time t: open spans grow to now. */
export const barEnd = (b: Bar, t: number) => b.end ?? Math.max(b.start, t);

const progress = (b: Bar, t: number) => {
  const end = barEnd(b, t);
  if (t <= b.start) return 0;
  if (end <= b.start || t >= end) return 1;
  return (t - b.start) / (end - b.start);
};

/** Tokens and cost so far: each span counts in proportion to how much of it has played. */
export function totals(model: Model, t: number) {
  let tokens = 0;
  let cost = 0;
  for (const b of model.bars) {
    if (b.start > t) continue;
    const p = progress(b, t);
    tokens += b.tokens * p;
    cost += (b.cost ?? (b.tokens * model.rows[b.row].price) / 1e6) * p;
  }
  return { tokens, cost };
}

/** Agents doing real work at time t. */
export function working(model: Model, t: number) {
  let n = 0;
  for (const row of model.rows) if (row.spans.some((b) => b.kind !== "waiting" && b.start <= t && t < barEnd(b, t))) n++;
  return n;
}

/** The spans and connectors a pinned span is traced to. */
export interface Path {
  bars: Set<string>;
  links: Set<number>;
}

/**
 * The orchestrator's span traces to the other end of each handoff it sends or receives. A subagent's span traces its
 * whole task: the handoff that brought the work in, every span until the result goes back, and both ends.
 */
export function tracePath(model: Model, bar: Bar): Path {
  const bars = new Set([bar.id]);
  const links = new Set<number>();
  const add = (l: Link | undefined) => {
    if (!l) return;
    links.add(l.index);
    if (l.source) bars.add(l.source.id);
    if (l.target) bars.add(l.target.id);
  };
  if (bar.row === 0) {
    for (const l of bar.links) add(l);
    return { bars, links };
  }
  const into = [...model.links].reverse().find((l) => l.to === bar.row && l.target && l.target.start <= bar.start);
  const back = model.links.find((l) => l.from === bar.row && l.source && (l.source.end ?? Infinity) >= (bar.end ?? Infinity));
  const lo = into?.target?.start ?? -Infinity;
  const hi = back?.source?.start ?? Infinity;
  for (const b of model.rows[bar.row].spans) if (b.start >= lo && b.start <= hi) bars.add(b.id);
  add(into);
  add(back);
  return { bars, links };
}

export const KIND_LABEL: Record<SpanKind, string> = { thinking: "Thinking", tool: "Tool call", waiting: "Waiting" };

export const formatTime = (t: number) => `${t.toFixed(1)}s`;
export const formatTokens = (n: number) => Math.round(n).toLocaleString("en-US");
export const formatCost = (n: number) => `$${n.toFixed(2)}`;

/** Agent, kind, tool, failure, what it did, time range and tokens. */
export function spanName(row: Row, b: Bar) {
  const head = [row.name, KIND_LABEL[b.kind], b.toolName, b.failed ? "failed" : undefined].filter(Boolean).join(", ");
  const range = b.end === null ? `from ${formatTime(b.start)}` : `${formatTime(b.start)} to ${formatTime(b.end)}`;
  return `${head}: ${b.label}, ${range}${b.tokens ? `, ${formatTokens(b.tokens)} tokens` : ""}`;
}

/** Gridline spacing: the smallest round step that keeps about six ticks or fewer. */
export function tickStep(axis: number) {
  for (const step of [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600]) if (axis / step <= 6) return step;
  return 3600;
}

export function formatTick(t: number) {
  if (t < 60) return `${Number(t.toFixed(1))}s`;
  const m = Math.floor(t / 60);
  const s = Math.round(t % 60);
  return s ? `${m}m ${s}s` : `${m}m`;
}
