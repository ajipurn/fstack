import type { GenerationModel, GenerationPricing, GenerationStatus, GenerationUsage } from "./types";

export const DASH = "–";

export const formatMs = (ms: number) => {
  const r = Math.max(0, Math.round(ms));
  return r < 1000 ? `${r}ms` : `${(r / 1000).toFixed(2)}s`;
};
export const formatTokens = (n: number) => Math.round(n).toLocaleString("en-US");
export const formatSpeed = (n: number) => String(Math.round(n));
/** Below this a cost has no digit within twelve decimals, so it reads as "<$0.000000000001". */
const SMALLEST_USD = 1e-12;

/**
 * Dollars: two decimals from $1, four below it, and below a cent two significant digits ($0.000038, $0.0012), so a
 * cost too small for four decimals never reads as zero. A real zero reads "$0.00". The bands go by the rounded value,
 * so $0.99999 reads "$1.00".
 */
export function formatUsd(usd: number) {
  const size = Math.abs(usd);
  if (size === 0) return "$0.00";
  if (size < SMALLEST_USD) return `<$${SMALLEST_USD.toFixed(12)}`;
  if (Number(size.toFixed(4)) >= 1) return `$${usd.toFixed(2)}`;
  if (size >= 0.01) return `$${usd.toFixed(4)}`;
  // Two significant digits, keeping at least four decimals; zeros past the fourth decimal go.
  const digits = Math.min(12, Math.max(4, 1 - Math.floor(Math.log10(size))));
  return `$${usd.toFixed(digits).replace(/(\.\d{4}\d*?)0+$/, "$1")}`;
}
export const formatRate = (perMillion: number) => `$${perMillion.toFixed(2)}/M`;

/** Speed below this much generation time is noise, so the cell keeps its dash until then. */
const MIN_GENERATION_MS = 250;

/** Tokens per second as of a chunk landing `generationMs` after the first token, or null while too early to tell. */
export function measureSpeed(outputTokens: number, generationMs: number) {
  return outputTokens > 0 && generationMs >= MIN_GENERATION_MS ? outputTokens / (generationMs / 1000) : null;
}

/** The settled speed: given, or derived from the duration; otherwise the last chunk measurement. */
export function settledSpeed(usage: GenerationUsage, measured: number | null) {
  if (usage.tokensPerSecond != null) return usage.tokensPerSecond;
  const { durationMs, ttftMs, outputTokens = 0 } = usage;
  if (durationMs != null && ttftMs != null && durationMs > ttftMs && outputTokens > 0) return outputTokens / ((durationMs - ttftMs) / 1000);
  return measured;
}

export type CostRowKey = "input" | "cached" | "output" | "reasoning";

export interface CostRow {
  key: CostRowKey;
  label: string;
  tokens: number;
  /** USD per million, when pricing is known. */
  rate?: number;
  cost?: number;
}

export interface CostBreakdown {
  rows: CostRow[];
  totalTokens: number;
  totalCost?: number;
}

/** Input bills uncached tokens only; reasoning bills at the output rate; cached input defaults to the input rate. */
export function costBreakdown(usage: GenerationUsage, pricing?: GenerationPricing): CostBreakdown {
  const cached = usage.cachedTokens;
  const row = (key: CostRowKey, label: string, tokens: number, rate?: number): CostRow => ({
    key,
    label,
    tokens,
    rate,
    cost: rate == null ? undefined : (tokens * rate) / 1e6,
  });
  const rows = [row("input", "Input", Math.max(0, (usage.inputTokens ?? 0) - (cached ?? 0)), pricing?.input)];
  if (cached != null) rows.push(row("cached", "Cached input", cached, pricing ? (pricing.cachedInput ?? pricing.input) : undefined));
  rows.push(row("output", "Output", usage.outputTokens ?? 0, pricing?.output));
  if (usage.reasoningTokens != null) rows.push(row("reasoning", "Reasoning", usage.reasoningTokens, pricing?.output));
  const priced = rows.reduce((sum, r) => sum + (r.cost ?? 0), 0);
  return {
    rows,
    totalTokens: rows.reduce((sum, r) => sum + r.tokens, 0),
    totalCost: usage.costUsd ?? (pricing ? priced : undefined),
  };
}

export function statusLabel(status: GenerationStatus, durationMs?: number) {
  switch (status) {
    case "idle":
      return "Idle";
    case "waiting":
      return "Waiting";
    case "streaming":
      return "Streaming";
    case "done":
      return durationMs == null ? "Done" : `Done in ${formatMs(durationMs)}`;
    case "stopped":
      return durationMs == null ? "Stopped" : `Stopped at ${formatMs(durationMs)}`;
    case "error":
      return "Failed";
  }
}

interface Outcome {
  status: GenerationStatus;
  name: string;
  usage: GenerationUsage;
  speed: number | null;
  cost?: number;
  error?: string;
}

/** What the polite status region says for a status: settled outcomes, failures and stops, never the live counts. */
export function announcement({ status, name, usage, speed, cost, error }: Outcome) {
  const tokens = `${formatTokens(usage.outputTokens ?? 0)} output tokens`;
  const at = speed == null ? "" : ` at ${formatSpeed(speed)} tokens per second`;
  const price = cost == null ? "" : `, ${formatUsd(cost)}`;
  const duration = (word: string) => (usage.durationMs == null ? "" : ` ${word} ${formatMs(usage.durationMs)}`);
  switch (status) {
    case "waiting":
      return `Request sent to ${name}.`;
    case "done":
      return `${name} done${duration("in")}, ${tokens}${at}${price}.`;
    case "stopped":
      return `${name} stopped${duration("at")}, ${tokens}${price}.`;
    case "error":
      return error ? `${name} failed. ${error}` : `${name} failed.`;
    default:
      return "";
  }
}

/** The stats as the copy button puts them on the clipboard. Unknown fields are left out. */
export function statsJson(model: GenerationModel | undefined, status: GenerationStatus, usage: GenerationUsage, speed: number | null, cost?: number) {
  const round = (n: number | null | undefined, digits: number) => (n == null ? undefined : Number(n.toFixed(digits)));
  return JSON.stringify(
    {
      model: model?.id ?? model?.name,
      status,
      ttftMs: round(usage.ttftMs, 0),
      durationMs: round(usage.durationMs, 0),
      tokensPerSecond: round(speed, 1),
      inputTokens: usage.inputTokens,
      cachedTokens: usage.cachedTokens,
      outputTokens: usage.outputTokens,
      reasoningTokens: usage.reasoningTokens,
      costUsd: round(cost, 10),
    },
    null,
    2,
  );
}
