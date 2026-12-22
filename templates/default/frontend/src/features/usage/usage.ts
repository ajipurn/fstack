import { type DateRange, type DateRangePreset, defaultDateRangePresets } from "@/components/pui/date-range-picker/date-range-picker";
import { dayIn } from "../../lib/format";
import type { Capability, DayRange } from "../../lib/types";

/** What a request did, as the filter and the breakdown name it. */
export const CAPABILITIES: { value: Capability; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "transcribe", label: "Transcription" },
  { value: "speech", label: "Speech" },
];

/** The longest range the summary takes. */
export const MAX_DAYS = 365;

/** Today in the workspace's time zone, as a local date: the summary counts whole days there,
 *  so a range ends on that zone's today, whatever day it is where the browser is. */
export function zoneToday(now = new Date()): Date {
  const [year, month, day] = dayIn(now).split("-").map(Number);
  return new Date(year, month - 1, day);
}

export function lastDays(days: number, today = zoneToday()): DateRange {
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

/** pui's presets with the last 90 days after the last 30, each counted from the zone's today. */
export const PRESETS: DateRangePreset[] = defaultDateRangePresets
  .flatMap((preset) => (preset.label === "Last 30 days" ? [preset, LAST_90] : [preset]))
  .map(({ label, range }) => ({ label, range: () => range(zoneToday()) }));
