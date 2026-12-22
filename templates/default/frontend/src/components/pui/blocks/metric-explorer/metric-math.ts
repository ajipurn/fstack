import type { Metric, Range } from "./model";

/** The days every series covers: index 0 falls on `first` (UTC ms), and `last` is the index of today. */
export interface Timeline {
  first: number;
  last: number;
}

const DAY = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The timeline of `length` daily values whose last one falls on `endDate`'s UTC day. */
export function timelineOf(endDate: Date, length: number): Timeline {
  const last = length - 1;
  const end = Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate());
  return { first: end - last * DAY, last };
}

export const dateOf = (t: Timeline, i: number) => new Date(t.first + i * DAY);

const shortDay = (d: Date) => `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;

export function dayLabel(t: Timeline, i: number, withYear = false) {
  const d = dateOf(t, i);
  return withYear ? `${shortDay(d)}, ${d.getUTCFullYear()}` : shortDay(d);
}

export const windowStart = (t: Timeline, range: Range) => t.last - range.days + 1;

/** The points a scrubber stops at and the table lists: every day, or every week back from today. */
export function scrubPoints(t: Timeline, range: Range) {
  const start = windowStart(t, range);
  const out: number[] = [];
  for (let i = t.last; i >= start; i -= range.step) out.unshift(i);
  return out;
}

/** Card sparklines: the window's points, with the comparison day in front for the weekly view. */
export const sparkPoints = (t: Timeline, range: Range) =>
  range.step === 1 ? scrubPoints(t, range) : [t.last - range.days, ...scrubPoints(t, range)];

export function windowLabel(t: Timeline, range: Range) {
  const start = windowStart(t, range);
  const years = dateOf(t, start).getUTCFullYear() !== dateOf(t, t.last).getUTCFullYear();
  return `${dayLabel(t, start, years)} – ${dayLabel(t, t.last, years)}`;
}

/** The colour: whether the move is good or bad for this metric, or neither. */
export type Tone = "good" | "bad" | "flat";
/** The arrow: the way the number moved. "none" has no arrow, for a comparison that can't be made. */
export type Direction = "up" | "down" | "flat" | "none";

export interface Comparison {
  /** "+1.2%", "−1.1 pts", "0.0 pts", "New" when the base is zero, "—" when either side has no figure */
  text: string;
  /** "up 1.2%", "down 1.1 points", "unchanged", "up from $0.00", "no comparison" */
  words: string;
  tone: Tone;
  direction: Direction;
}

const toneOf = (metric: Metric, direction: Direction): Tone => {
  const better = metric.better ?? "up";
  if (direction !== "up" && direction !== "down") return "flat";
  if (better === "neutral") return "flat";
  return direction === better ? "good" : "bad";
};

/** Compares a figure with its base. A relative change from zero is "New", not an infinite percentage. */
export function compare(metric: Metric, value: number | null, base: number | null): Comparison {
  if (value === null || base === null) return { text: "—", words: "no comparison", tone: "flat", direction: "none" };
  if (metric.change === "relative" && base === 0 && value !== 0) {
    // Anything from nothing is news, not progress or a setback, so it takes no colour.
    const direction = value > 0 ? "up" : "down";
    return { text: "New", words: `${direction} from ${metric.format(0)}`, tone: "flat", direction };
  }
  const delta = metric.change === "relative" ? (base === 0 ? 0 : (value / base - 1) * 100) : value - base;
  const size = Math.abs(delta).toFixed(1);
  const direction: Direction = size === "0.0" ? "flat" : delta > 0 ? "up" : "down";
  const sign = direction === "up" ? "+" : direction === "down" ? "−" : "";
  const unit = metric.change === "relative" ? "%" : " pts";
  const wordUnit = metric.change === "relative" ? "%" : " points";
  return {
    text: `${sign}${size}${unit}`,
    words: direction === "flat" ? "unchanged" : `${direction} ${size}${wordUnit}`,
    tone: toneOf(metric, direction),
    direction,
  };
}

/** The figure of the window that ends on day `end`: its last day, or the sum or (weighted) mean of its days. */
export function windowValue(metric: Metric, range: Range, end: number): number | null {
  const how = metric.aggregate ?? "last";
  if (how === "last") return metric.series[end];
  let total = 0;
  let weight = 0;
  for (let i = end - range.days + 1; i <= end; i++) {
    const w = how === "mean" ? metric.weights?.[i] ?? 1 : 1;
    total += metric.series[i] * w;
    weight += w;
  }
  if (how === "sum") return total;
  return weight ? total / weight : null;
}

/** A figure as a screen reader hears it: "no data" when the window has none. */
export const spoken = (metric: Metric, value: number | null) => (value === null ? "no data" : metric.format(value));

/** The current window's figure. */
export const currentValue = (t: Timeline, metric: Metric, range: Range) => windowValue(metric, range, t.last);

/** The window's comparison: today against the same day one window earlier, or the window against the one before it. */
export const windowChange = (t: Timeline, metric: Metric, range: Range) =>
  compare(metric, windowValue(metric, range, t.last), windowValue(metric, range, t.last - range.days));

/** What the window is compared with: "30 days ago" for a day's level, "the previous 30 days" for a window's total or mean. */
export const agoLabel = (range: Range, metric: Metric) =>
  (metric.aggregate ?? "last") === "last" ? `${range.span} ago` : `the previous ${range.span}`;

export interface Domain {
  lo: number;
  hi: number;
  step: number;
}

const STEPS = [1, 1.5, 2, 2.5, 3, 4, 5];
const TICKS = 5;
const PAD = 0.03;

/**
 * A y domain of five evenly spaced ticks on a readable step that covers the window and its
 * comparison line with a little air. Steps the tick format would have to round are skipped.
 * A window that never goes below zero gets no air below zero, so no tick is negative.
 */
export function niceDomain(t: Timeline, metric: Metric, range: Range): Domain {
  const s = metric.series;
  let min = Infinity;
  let max = -Infinity;
  for (let i = windowStart(t, range); i <= t.last; i++) {
    for (const v of [s[i], s[i - range.days]]) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  const pad = (max - min) * PAD || Math.abs(max) * 0.01 || 1;
  min = min >= 0 ? Math.max(0, min - pad) : min - pad;
  max += pad;
  const raw = (max - min) / (TICKS - 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  for (const scale of [mag / 10, mag, mag * 10, mag * 100]) {
    for (const m of STEPS) {
      const step = m * scale;
      const units = step / metric.tickUnit;
      if (step < raw - 1e-9 || Math.abs(units - Math.round(units)) > 1e-6 || units < 1) continue;
      const lo = Math.floor(min / step + 1e-9) * step;
      const hi = lo + step * (TICKS - 1);
      if (hi >= max - 1e-9) return { lo: +lo.toFixed(6), hi: +hi.toFixed(6), step };
    }
  }
  return { lo: min, hi: max, step: (max - min) / (TICKS - 1) };
}

export interface Tick {
  index: number;
  label: string;
}

interface TickLevel {
  /** Typical days between ticks, for spacing. */
  days: number;
  at: (d: Date, i: number, monday: number) => boolean;
  label: (d: Date) => string;
}

const firstOf = (d: Date) => d.getUTCDate() === 1;
const LEVELS: Record<string, TickLevel> = {
  week: { days: 7, at: (_, i, monday) => (monday - i) % 7 === 0, label: shortDay },
  fortnight: { days: 14, at: (_, i, monday) => (monday - i) % 14 === 0, label: shortDay },
  half: { days: 365.25 / 24, at: (d) => d.getUTCDate() === 1 || d.getUTCDate() === 15, label: shortDay },
  month: { days: 365.25 / 12, at: firstOf, label: (d) => MONTHS[d.getUTCMonth()] },
  quarter: {
    days: 365.25 / 4,
    at: (d) => firstOf(d) && d.getUTCMonth() % 3 === 0,
    label: (d) => `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`,
  },
};
const DAILY = [LEVELS.week, LEVELS.fortnight, LEVELS.half, LEVELS.month];
const WEEKLY = [LEVELS.month, LEVELS.quarter];
/** Neighbouring ticks need about two label widths between their centres. */
const ROOM = 2;

/**
 * The finest tick level whose labels have room at this plot width: Mondays every week or two,
 * the 1st and 15th, month starts, then quarters. The coarsest level is the fallback.
 */
export function xTicks(t: Timeline, range: Range, plotWidth: number, measure: (label: string) => number): Tick[] {
  const start = windowStart(t, range);
  const perDay = plotWidth / (t.last - start);
  let monday = t.last;
  while (dateOf(t, monday).getUTCDay() !== 1) monday--;
  const levels = range.step === 7 ? WEEKLY : DAILY;
  let ticks: Tick[] = [];
  for (const level of levels) {
    ticks = [];
    for (let i = start; i <= t.last; i++) {
      const d = dateOf(t, i);
      if (level.at(d, i, monday)) ticks.push({ index: i, label: level.label(d) });
    }
    const widest = Math.max(0, ...ticks.map((t) => measure(t.label)));
    if (level.days * perDay >= ROOM * widest - 0.5) break;
  }
  return ticks;
}
