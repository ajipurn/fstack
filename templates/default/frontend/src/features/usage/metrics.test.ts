import { expect, it } from "vitest";
import { daysOf, endDateOf, RANGES, requestMetrics, SERIES_DAYS, unitOf } from "./metrics";

const day = (n: number, calls: number, errors = 0, cost = 0, latency = 0) => ({
  day: `2026-12-${String(n).padStart(2, "0")}`,
  calls,
  errors,
  cost_usd: cost,
  tokens: calls * 100,
  avg_latency_ms: latency,
  audio_seconds: calls * 2,
  characters: calls * 30,
});
const DAYS = [day(10, 0), day(11, 4, 1, 0.5, 1200), day(12, 10, 0, 1.25, 300)];
const ALL = ["spend", "requests", "tokens", "audio", "characters", "errors", "latency"] as const;
const byId = Object.fromEntries(requestMetrics(DAYS, ALL).map((m) => [m.id, m]));

it("holds the longest window and the one before it, ending on the last day", () => {
  expect(RANGES.map((r) => r.days)).toEqual([7, 30, 90]);
  expect(SERIES_DAYS).toBe(181);
  expect([daysOf("7d"), daysOf("90d"), daysOf("nonsense")]).toEqual([7, 90, 30]);
  expect(endDateOf(DAYS).toISOString()).toBe("2026-12-12T00:00:00.000Z");
});

it("lists the figures asked for, in that order", () => {
  expect(requestMetrics(DAYS, ["requests", "spend"]).map((m) => m.id)).toEqual(["requests", "spend"]);
});

it("adds up spend, requests and units, a value a day", () => {
  expect(byId.spend).toMatchObject({ aggregate: "sum", better: "down", change: "relative", series: [0, 0.5, 1.25] });
  expect(byId.requests).toMatchObject({ aggregate: "sum", better: "neutral", series: [0, 4, 10] });
  expect(byId.tokens).toMatchObject({ aggregate: "sum", series: [0, 400, 1000] });
  expect(byId.audio).toMatchObject({ aggregate: "sum", series: [0, 8, 20] });
  expect(byId.characters).toMatchObject({ aggregate: "sum", series: [0, 120, 300] });
});

it("measures transcription in audio heard and speech in characters", () => {
  expect([unitOf(""), unitOf("text"), unitOf("transcribe"), unitOf("speech")]).toEqual(["tokens", "tokens", "audio", "characters"]);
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
  expect(byId.tokens.format(12_000)).toBe("12K");
  expect(byId.audio.format(61)).toBe("1:01");
});
