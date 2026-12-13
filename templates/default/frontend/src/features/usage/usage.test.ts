import { afterEach, expect, it, vi } from "vitest";
import { lastDays, toDayRange } from "./usage";

afterEach(() => vi.useRealTimers());

it("counts whole days, both ends included", () => {
  expect(toDayRange(lastDays(7, new Date(2025, 2, 2)))).toEqual({ start: "2025-02-24", end: "2025-03-02" });
  expect(toDayRange(lastDays(1, new Date(2025, 2, 2)))).toEqual({ start: "2025-03-02", end: "2025-03-02" });
});

it("ends a window on UTC's today, whatever day it is where the browser is", () => {
  vi.useFakeTimers({ now: new Date("2026-12-10T23:30:00Z") });
  expect(toDayRange(lastDays(30))).toEqual({ start: "2026-11-11", end: "2026-12-10" });
});
