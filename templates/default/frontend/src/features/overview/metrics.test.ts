import { expect, it } from "vitest";
import { endDateOf, overviewMetrics, RANGES, SERIES_DAYS } from "./metrics";

const day = (n: number, calls: number, errors = 0, cost = 0, latency = 0) => ({
  day: `2026-12-${String(n).padStart(2, "0")}`,
  calls,
  errors,
  cost_usd: cost,
  tokens: 0,
  avg_latency_ms: latency,
  audio_seconds: 0,
  characters: 0,
});
const DAYS = [day(10, 0), day(11, 4, 1, 0.5, 1200), day(12, 10, 0, 1.25, 300)];
const byId = Object.fromEntries(overviewMetrics(DAYS).map((m) => [m.id, m]));

it("holds the longest window and the one before it, ending on the last day", () => {
  expect(RANGES.map((r) => r.days)).toEqual([7, 30]);
  expect(SERIES_DAYS).toBe(61);
  expect(endDateOf(DAYS).toISOString()).toBe("2026-12-12T00:00:00.000Z");
});

it("adds up spend and requests, a value a day", () => {
  expect(byId.spend).toMatchObject({ aggregate: "sum", better: "down", change: "relative", series: [0, 0.5, 1.25] });
  expect(byId.requests).toMatchObject({ aggregate: "sum", better: "neutral", series: [0, 4, 10] });
});

it("averages the error rate and latency over the day's requests, so a quiet day weighs nothing", () => {
  expect(byId.errors).toMatchObject({ aggregate: "mean", change: "points", better: "down", series: [0, 25, 0], weights: [0, 4, 10] });
  expect(byId.latency).toMatchObject({ aggregate: "mean", better: "down", series: [0, 1200, 300], weights: [0, 4, 10] });
});

it("formats each in its own unit", () => {
  expect(byId.spend.format(1.25)).toBe("$1.25");
  expect(byId.requests.format(1234)).toBe("1,234");
  expect(byId.errors.format(25)).toBe("25%");
  expect(byId.errors.format(2.5)).toBe("2.5%");
  expect(byId.latency.format(1200)).toBe("1.2s");
});
