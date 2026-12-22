/** How the request log's days map onto pui's Metric explorer. */
import type { Metric, Range } from "@/components/pui/blocks/metric-explorer/metric-explorer";
import { count, ms, usd } from "../../lib/format";
import type { UsageSummary } from "../../lib/types";

type Day = UsageSummary["by_day"][number];

/** A week and a month, each beside the one before it. */
export const RANGES: Range[] = [
  { id: "7d", label: "7D", days: 7, step: 1, span: "7 days" },
  { id: "30d", label: "30D", days: 30, step: 1, span: "30 days" },
];

/** Days the series hold: the longest window and the one before it, and today. */
export const SERIES_DAYS = 2 * Math.max(...RANGES.map((range) => range.days)) + 1;

const pct = (value: number) => `${value.toFixed(value > 0 && value < 10 ? 1 : 0)}%`;

/**
 * The request log's figures, a value a day: spend and requests add up over a window, the error
 * rate and latency average over it weighted by the day's requests (a quiet day weighs nothing,
 * and a window without requests has no figure). Spend, errors and latency are better down.
 */
export function overviewMetrics(days: readonly Day[]): Metric[] {
  const calls = days.map((day) => day.calls);
  return [
    {
      id: "spend",
      label: "Spend",
      tab: "Spend",
      definition: "What the requests cost at the catalog's prices; an unpriced request adds nothing.",
      change: "relative",
      better: "down",
      aggregate: "sum",
      tickUnit: 0.01,
      format: (value) => usd(value),
      formatTick: (value) => usd(value),
      series: days.map((day) => day.cost_usd),
    },
    {
      id: "requests",
      label: "Requests",
      tab: "Requests",
      definition: "Requests sent to providers, failed ones too.",
      change: "relative",
      better: "neutral",
      aggregate: "sum",
      tickUnit: 1,
      format: count,
      formatTick: count,
      series: calls,
    },
    {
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
    {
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
  ];
}

/** The day of the series' last value, as a date at midnight UTC (the explorer labels it so). */
export const endDateOf = (days: readonly Day[]) => new Date(`${days[days.length - 1].day}T00:00:00Z`);
