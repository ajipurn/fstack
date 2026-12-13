/** How the request log's days map onto pui's Metric explorer (`pui/metric-explorer`). */
import type { Metric, Range } from "pui/metric-explorer";
import { clock, count, ms, tokens, usd } from "../../lib/format";
import type { Capability, UsageSummary } from "../../lib/types";

type Day = UsageSummary["by_day"][number];

/** A week, a month and a quarter, each beside the one before it. */
export const RANGES: Range[] = [
  { id: "7d", label: "7D", days: 7, step: 1, span: "7 days" },
  { id: "30d", label: "30D", days: 30, step: 1, span: "30 days" },
  { id: "90d", label: "90D", days: 90, step: 7, span: "90 days" },
];

/** Days the series hold: the longest window and the one before it, and today. */
export const SERIES_DAYS = 2 * Math.max(...RANGES.map((range) => range.days)) + 1;

/** The window a range id names, in days; an unknown id is the month. */
export const daysOf = (rangeId: string) => RANGES.find((range) => range.id === rangeId)?.days ?? 30;

const pct = (value: number) => `${value.toFixed(value > 0 && value < 10 ? 1 : 0)}%`;

export type Figure = "spend" | "requests" | "tokens" | "audio" | "characters" | "errors" | "latency";

/** What a request is measured in: tokens, or what transcription heard and speech said. */
export type Unit = Extract<Figure, "tokens" | "audio" | "characters">;

export const unitOf = (capability: Capability | ""): Unit =>
  capability === "transcribe" ? "audio" : capability === "speech" ? "characters" : "tokens";

/**
 * The request log's figures, a value a day, in the order `figures` names them: spend,
 * requests and units add up over a window, the error rate and latency average over it
 * weighted by the day's requests (a quiet day weighs nothing, and a window without requests
 * has no figure). Spend, errors and latency are better down.
 */
export function requestMetrics(days: readonly Day[], figures: readonly Figure[]): Metric[] {
  const calls = days.map((day) => day.calls);
  const sum = { change: "relative", better: "neutral", aggregate: "sum", tickUnit: 1 } as const;
  const all: Record<Figure, Metric> = {
    spend: {
      ...sum,
      id: "spend",
      label: "Spend",
      tab: "Spend",
      definition: "What the requests cost at the catalog's prices; an unpriced request adds nothing.",
      better: "down",
      tickUnit: 0.01,
      format: (value) => usd(value),
      formatTick: (value) => usd(value),
      series: days.map((day) => day.cost_usd),
    },
    requests: {
      ...sum,
      id: "requests",
      label: "Requests",
      tab: "Requests",
      definition: "Requests sent to providers, failed ones too.",
      format: count,
      formatTick: count,
      series: calls,
    },
    tokens: {
      ...sum,
      id: "tokens",
      label: "Tokens",
      tab: "Tokens",
      definition: "Tokens in and out of the models.",
      format: tokens,
      formatTick: tokens,
      series: days.map((day) => day.tokens),
    },
    audio: {
      ...sum,
      id: "audio",
      label: "Audio heard",
      tab: "Audio",
      definition: "How long the transcribed recordings ran.",
      format: clock,
      formatTick: clock,
      series: days.map((day) => day.audio_seconds),
    },
    characters: {
      ...sum,
      id: "characters",
      label: "Characters spoken",
      tab: "Characters",
      definition: "Characters of text turned into speech.",
      format: count,
      formatTick: count,
      series: days.map((day) => day.characters),
    },
    errors: {
      id: "errors",
      label: "Error rate",
      tab: "Errors",
      definition: "Requests that failed, of all requests.",
      change: "points",
      better: "down",
      aggregate: "mean",
      weights: calls,
      tickUnit: 0.1,
      format: pct,
      formatTick: pct,
      series: days.map((day) => (day.calls ? (day.errors / day.calls) * 100 : 0)),
    },
    latency: {
      id: "latency",
      label: "Avg latency",
      tab: "Latency",
      definition: "How long a request took to answer, on average.",
      change: "relative",
      better: "down",
      aggregate: "mean",
      weights: calls,
      tickUnit: 1,
      format: (value) => ms(value),
      formatTick: (value) => ms(value),
      series: days.map((day) => day.avg_latency_ms),
    },
  };
  return figures.map((figure) => all[figure]);
}

/** The UTC day of the series' last value. */
export const endDateOf = (days: readonly Day[]) => new Date(`${days[days.length - 1].day}T00:00:00Z`);
