import { type DateRange, type DateRangePreset, defaultDateRangePresets } from "pui/date-range-picker";
import type { SunburstNode } from "pui/sunburst";
import type { DayRange, UsageSummary } from "../../lib/types";

/** The longest range the summary takes. */
export const MAX_DAYS = 365;

/** Today in UTC, as a local date: the summary counts whole UTC days, so presets end on UTC's today. */
export function utcToday(now = new Date()): Date {
  return new Date(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

export function lastDays(days: number, today = utcToday()): DateRange {
  return { start: new Date(today.getFullYear(), today.getMonth(), today.getDate() - days + 1), end: today };
}

export function dayCount(range: DateRange): number {
  return Math.round((range.end.getTime() - range.start.getTime()) / 86_400_000) + 1;
}

const dayKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

export function toDayRange(range: DateRange): DayRange {
  return { start: dayKey(range.start), end: dayKey(range.end) };
}

const LAST_90: DateRangePreset = { label: "Last 90 days", range: (today) => lastDays(90, today) };

/** pui's presets with the last 90 days after the last 30, each counted from UTC's today. */
export const PRESETS: DateRangePreset[] = defaultDateRangePresets
  .flatMap((preset) => (preset.label === "Last 30 days" ? [preset, LAST_90] : [preset]))
  .map(({ label, range }) => ({ label, range: () => range(utcToday()) }));

/** Cost by provider, then model. Rows without cost (unpriced or free) have no share of it and are left out. */
export function spendTree(rows: UsageSummary["by_model"]): SunburstNode {
  const providers = new Map<string, SunburstNode[]>();
  for (const row of rows) {
    if (row.cost_usd <= 0) continue;
    const name = row.provider_name || "Unnamed provider";
    const models = providers.get(name) ?? [];
    models.push({ id: `model:${name}/${row.model}`, label: row.model, value: row.cost_usd });
    providers.set(name, models);
  }
  const total = (models: SunburstNode[]) => models.reduce((sum, model) => sum + (model.value ?? 0), 0);
  return {
    id: "spend",
    label: "Spend",
    children: [...providers]
      .sort(([, a], [, b]) => total(b) - total(a))
      .map(([name, children]) => ({ id: `provider:${name}`, label: name, children })),
  };
}
