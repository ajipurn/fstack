import { afterEach, describe, expect, it, vi } from "vitest";
import { setTimeZone } from "../../lib/format";
import { dayCount, lastDays, MAX_DAYS, PRESETS, toDayRange, zoneToday } from "./usage";

afterEach(() => {
  vi.useRealTimers();
  setTimeZone(undefined);
});

describe("ranges", () => {
  it("counts whole days, both ends included", () => {
    const week = lastDays(7, new Date(2025, 2, 2));
    expect(toDayRange(week)).toEqual({ start: "2025-02-24", end: "2025-03-02" });
    expect(dayCount(week)).toBe(7);
    expect(dayCount(lastDays(1, new Date(2025, 2, 2)))).toBe(1);
  });

  it("ends on the workspace zone's today, whatever day it is where the browser is", () => {
    // 17:30 UTC on 10 December is already the 11th in Jakarta (UTC+7), and still the 10th in UTC.
    vi.useFakeTimers({ now: new Date("2026-12-10T17:30:00Z") });
    expect(toDayRange(lastDays(1)).end).toBe("2026-12-11");
    setTimeZone("UTC");
    expect(toDayRange({ start: zoneToday(), end: zoneToday() }).end).toBe("2026-12-10");
    const elsewhere = new Date(2000, 0, 1);
    for (const preset of PRESETS.filter((p) => p.label.startsWith("Last ") && p.label.endsWith(" days"))) {
      expect(toDayRange(preset.range(elsewhere)).end).toBe("2026-12-10");
    }
  });

  it("offers the last 7, 30 and 90 days among pui's presets, each within the limit", () => {
    vi.useFakeTimers({ now: new Date("2026-12-10T12:00:00Z") });
    const labels = PRESETS.map((p) => p.label);
    expect(labels.filter((l) => /^Last \d+ days$/.test(l))).toEqual(["Last 7 days", "Last 30 days", "Last 90 days"]);
    expect(labels).toEqual(expect.arrayContaining(["Today", "Yesterday", "This month", "Last month"]));
    const today = new Date(2026, 11, 10);
    for (const preset of PRESETS) expect(dayCount(preset.range(today))).toBeLessThanOrEqual(MAX_DAYS);
    expect(dayCount(PRESETS.find((p) => p.label === "Last 90 days")!.range(today))).toBe(90);
  });
});
