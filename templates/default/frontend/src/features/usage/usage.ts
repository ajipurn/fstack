import type { DateRange } from "pui/date-range-picker";
import type { Capability, DayRange } from "../../lib/types";

/** What a request did, as the filter and the breakdown name it. */
export const CAPABILITIES: { value: Capability; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "transcribe", label: "Transcription" },
  { value: "speech", label: "Speech" },
];

/** Today in UTC, as a local date: the summary counts whole UTC days, so a window ends on UTC's today. */
export function utcToday(now = new Date()): Date {
  return new Date(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

export function lastDays(days: number, today = utcToday()): DateRange {
  return { start: new Date(today.getFullYear(), today.getMonth(), today.getDate() - days + 1), end: today };
}

const dayKey = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

export function toDayRange(range: DateRange): DayRange {
  return { start: dayKey(range.start), end: dayKey(range.end) };
}
