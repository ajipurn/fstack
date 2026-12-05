/** Pure helpers for the integration pages: statuses, colours and reasons as words and tones. */
import { count } from "../../lib/format";
import type { Tone } from "../../ui";
import type { Mark } from "../narratives/types";
import type { Colour, CompetencyBreakdown, Contribution, IntegrationParticipant, KeyActionBreakdown, Kind, RatingSource, ResultReason, Scope, Source, Status } from "./types";

export const STATUS_LABEL: Record<Status | "no_lookup", string> = {
  final: "Final",
  provisional: "Provisional",
  pending: "Pending",
  no_lookup: "No rating",
};
export const STATUS_TONE: Record<Status | "no_lookup", Tone> = { final: "ok", provisional: "warn", pending: "neutral", no_lookup: "danger" };
export const STATUSES: Status[] = ["final", "provisional", "pending"];

export const COLOUR_TONE: Record<Colour, Tone> = { green: "ok", yellow: "warn", red: "danger" };
/** A key action's mark from its colour, as the backend publishes it (rules.MARKS). */
export const COLOUR_MARK: Record<Colour, Mark> = { green: "+", yellow: "/", red: "-" };

export const REASON_LABEL: Record<ResultReason, string> = {
  missing: "no result",
  not_rated: "not rated",
  not_assessed: "not assessed",
  flagged: "flagged",
};

export const SCOPE_LABEL: Record<Scope, string> = { key_action: "Key action", competency: "Competency" };
export const KIND_LABEL: Record<Kind, string> = { colour: "Colour", level: "Level", score: "Score" };

/** "12 final · 2 provisional", in status order, the zeros left out; "" for none. */
export function statusCounts(counts: Partial<Record<Status, number>> | undefined): string {
  return STATUSES.filter((status) => counts?.[status])
    .map((status) => `${count(counts![status]!)} ${status}`)
    .join(" · ");
}

/** What a participant's integration chip says on hover: why it is pending, or what final means. */
export function participantHint(entry: Pick<IntegrationParticipant, "status" | "reasons" | "key_actions">): string {
  const actions = statusCounts(entry.key_actions);
  const tail = actions ? ` Key actions: ${actions}.` : "";
  if (entry.status === "pending") return `${entry.reasons.join(" ") || "Waiting for instrument results."}${tail}`;
  if (entry.status === "provisional") return `Rated, but an optional instrument's result is missing somewhere: its weight went to the others.${tail}`;
  if (entry.status === "final") return `Rated from every instrument's result.${tail}`;
  return "No instrument results yet.";
}

/** Why a key action has no score, or what it was scored without; null when nothing is missing. */
export function keyActionNote(action: Pick<KeyActionBreakdown, "waiting" | "left_out" | "problem">): string | null {
  const parts: string[] = [];
  if (action.problem) parts.push(action.problem);
  if (action.waiting.length) parts.push(`Waiting for ${action.waiting.join(", ")}.`);
  if (action.left_out.length) parts.push(`Without ${action.left_out.join(", ")} (optional): its weight went to the others.`);
  return parts.length ? parts.join(" ") : null;
}

/** A competency's colours as "2 red · 1 yellow · 3 green". */
export const colours = (competency: Pick<CompetencyBreakdown, "red" | "yellow" | "green">) =>
  `${competency.red} red · ${competency.yellow} yellow · ${competency.green} green`;

/** A contribution's result as text: its colour, level or score, or why there is none. */
export function resultText(entry: Pick<Contribution, "kind" | "value" | "colour" | "reason">): string {
  if (entry.reason) return REASON_LABEL[entry.reason];
  if (entry.kind === "colour") return entry.colour ?? "—";
  if (entry.value === null) return "—";
  return entry.kind === "level" ? String(entry.value) : signed(entry.value);
}

/** A score with its sign and two decimals: 0.375 → "+0.38", −0.2 → "−0.20". */
export function signed(value: number): string {
  const text = Math.abs(value).toFixed(2);
  if (Number(text) === 0) return "0.00";
  return `${value > 0 ? "+" : "−"}${text}`;
}

// ── the rating source ───────────────────────────────────────────────────────

const people = (n: number) => `${count(n)} ${n === 1 ? "participant" : "participants"}`;

/** What a switch to `to` changes, in words, from the counts the API gives. */
export function switchText(source: Source, to: RatingSource): string {
  if (to === "integration") {
    const computed = Object.values(source.computed).reduce((sum, n) => sum + (n ?? 0), 0);
    const imported = source.imported_participants
      ? `The imported ratings and marks of ${people(source.imported_participants)} are deleted.`
      : "No participant has imported ratings.";
    const results = computed
      ? `${people(computed)} with instrument results get what integration computed (${statusCounts(source.computed)}); a pending competency stays unrated.`
      : "No participant has instrument results yet.";
    return `${imported} ${results} Anyone else is left unrated, and narratives written from the old ratings go stale. Ratings workbooks can't be imported while integration is on.`;
  }
  const published = source.published_participants
    ? `The ratings and marks integration gave ${people(source.published_participants)} are deleted`
    : "Integration gave no participant ratings yet";
  return `${published}: import a ratings workbook to rate them. Integration is still computed, to look at.`;
}
