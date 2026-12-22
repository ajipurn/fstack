export interface Metric {
  id: string;
  /** Full name on cards, the readout and in announcements. */
  label: string;
  /** Short name on the metric tabs. */
  tab: string;
  /** One line under the chart: what the metric counts. */
  definition: string;
  /** "relative" compares as a percentage, "points" as a difference in percentage points. */
  change: "relative" | "points";
  /**
   * Which way is better. "up" (the default) colours a rise green and a fall red; "down" the other way round, for spend,
   * error rates and latency; "neutral" colours neither. The arrow always points the way the number moved.
   */
  better?: "up" | "down" | "neutral";
  /**
   * What a window's figure is. "last" (the default) is its last day, for levels such as MRR. "sum" adds its days, for daily
   * totals such as spend or requests. "mean" averages them, weighted by `weights` when given. The chart and the scrubber
   * always show the daily values.
   */
  aggregate?: "last" | "sum" | "mean";
  /**
   * Per-day weights for "mean", aligned with `series`. A daily error rate weighted by that day's requests averages to the
   * window's true rate: its errors over its requests. A window whose weights add up to 0 has no figure and shows "—".
   */
  weights?: readonly number[];
  /** Smallest axis step the tick format can show without rounding. */
  tickUnit: number;
  format: (value: number) => string;
  formatTick: (value: number, step: number) => string;
  /** One value per day, oldest first; the last one is today. Every metric's series has the same length. */
  series: readonly number[];
}

export interface Range {
  id: string;
  /** The segment's text: "30D". */
  label: string;
  /** Days in the window; the comparison looks this many days back. */
  days: number;
  /** Days between scrub points: daily, or weekly for long windows. */
  step: 1 | 7;
  /** "30 days", "12 months" */
  span: string;
}

/** 30 days, 90 days and 12 months (52 weeks), the explorer's default windows. */
export const DEFAULT_RANGES: readonly Range[] = [
  { id: "30d", label: "30D", days: 30, step: 1, span: "30 days" },
  { id: "90d", label: "90D", days: 90, step: 1, span: "90 days" },
  { id: "12m", label: "12M", days: 364, step: 7, span: "12 months" },
];
