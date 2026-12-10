import { afterEach, describe, expect, it, vi } from "vitest";
import type { UsageSummary } from "../../lib/types";
import { dayCount, lastDays, MAX_DAYS, PRESETS, spendTree, toDayRange, utcToday } from "./usage";

afterEach(() => vi.useRealTimers());

describe("ranges", () => {
  it("counts whole days, both ends included", () => {
    const week = lastDays(7, new Date(2025, 2, 2));
    expect(toDayRange(week)).toEqual({ start: "2025-02-24", end: "2025-03-02" });
    expect(dayCount(week)).toBe(7);
    expect(dayCount(lastDays(1, new Date(2025, 2, 2)))).toBe(1);
  });

  it("ends the presets on UTC's today, whatever day the picker thinks it is", () => {
    vi.useFakeTimers({ now: new Date("2026-12-10T23:30:00Z") });
    const today = toDayRange({ start: utcToday(), end: utcToday() }).end;
    expect(today).toBe("2026-12-10");
    const elsewhere = new Date(2000, 0, 1);
    for (const preset of PRESETS.filter((p) => p.label.startsWith("Last ") && p.label.endsWith(" days"))) {
      expect(toDayRange(preset.range(elsewhere)).end).toBe(today);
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

describe("spendTree", () => {
  const row = (provider_name: string, model: string, cost_usd: number): UsageSummary["by_model"][number] => ({
    provider_name,
    model,
    cost_usd,
    calls: 1,
    tokens: 10,
    errors: 0,
    avg_latency_ms: 5,
  });

  it("groups cost by provider, then model, biggest provider first", () => {
    const tree = spendTree([
      row("Anthropic", "claude-x", 2),
      row("OpenAI", "gpt-a", 1),
      row("OpenAI", "gpt-b", 0.5),
      row("OpenAI", "gpt-unpriced", 0),
      row("", "local-model", 0.1),
    ]);
    const providers = tree.children!.map((p) => [p.label, p.children!.map((m) => [m.label, m.value])]);
    expect(providers).toEqual([
      ["Anthropic", [["claude-x", 2]]],
      [
        "OpenAI",
        [
          ["gpt-a", 1],
          ["gpt-b", 0.5],
        ],
      ],
      ["Unnamed provider", [["local-model", 0.1]]],
    ]);
    const ids = [tree.id, ...tree.children!.flatMap((p) => [p.id, ...p.children!.map((m) => m.id)])];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("has nothing to draw when no call was priced", () => {
    expect(spendTree([]).children).toEqual([]);
    expect(spendTree([row("OpenAI", "gpt-unpriced", 0)]).children).toEqual([]);
  });
});
