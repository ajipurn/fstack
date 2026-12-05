/** Configure → Rating levels: the form's rows and the checks the API makes (services/narratives/levels.py). */
import type { RatingLevel } from "./types";

export const MAX_LEVELS = 20;

/** A row as typed: every field a string until it is saved. */
export type Draft = { key: string; score: string; label: string; interpretation: string; band_start: string; band_end: string };
export type LevelInput = Pick<RatingLevel, "score" | "label" | "interpretation" | "band_start" | "band_end">;

let next = 0;
const newKey = () => `row-${++next}`;

export function toDrafts(levels: RatingLevel[]): Draft[] {
  return levels.map((level) => ({
    key: newKey(),
    score: String(level.score),
    label: level.label,
    interpretation: level.interpretation,
    band_start: String(level.band_start),
    band_end: String(level.band_end),
  }));
}

/** A new row after `rows`: the next score, its band starting where the last one ends. */
export function blankDraft(rows: Draft[]): Draft {
  const scores = rows.map((row) => Number(row.score)).filter(Number.isInteger);
  const ends = rows.map((row) => Number(row.band_end)).filter(Number.isFinite);
  const score = scores.length ? Math.max(...scores) + 1 : 1;
  const start = ends.length ? Math.max(...ends) : score - 0.5;
  return { key: newKey(), score: String(score), label: "", interpretation: "", band_start: String(start), band_end: String(start + 1) };
}

const number = (text: string): number | null => {
  const value = text.trim() === "" ? Number.NaN : Number(text);
  return Number.isFinite(value) ? value : null;
};

/**
 * The rows as the API takes them, and what is wrong with them: a score per row (a whole
 * number from 0 to 100, used once), a label (1–80 characters, used once), an interpretation
 * of at most 1,000 characters, and a band that starts before it ends without overlapping
 * another. `levels` is null while anything is wrong.
 */
export function check(rows: Draft[]): { levels: LevelInput[] | null; problems: string[] } {
  const problems: string[] = [];
  if (!rows.length) problems.push("Add at least one level.");
  if (rows.length > MAX_LEVELS) problems.push(`At most ${MAX_LEVELS} levels.`);
  const scores = new Map<number, number>();
  const labels = new Map<string, number>();
  const levels: LevelInput[] = [];
  const bands: { row: number; start: number; end: number }[] = [];
  rows.forEach((row, index) => {
    const at = index + 1;
    const score = number(row.score);
    const label = row.label.trim();
    const start = number(row.band_start);
    const end = number(row.band_end);
    if (score === null || !Number.isInteger(score) || score < 0 || score > 100) {
      problems.push(`Row ${at}: the score is a whole number from 0 to 100.`);
    } else if (scores.has(score)) {
      problems.push(`Row ${at}: score ${score} is on row ${scores.get(score)} too.`);
    } else scores.set(score, at);
    if (!label || label.length > 80) problems.push(`Row ${at}: the label has 1 to 80 characters.`);
    else if (labels.has(label.toLowerCase())) problems.push(`Row ${at}: the label ${label} is on row ${labels.get(label.toLowerCase())} too.`);
    else labels.set(label.toLowerCase(), at);
    if (row.interpretation.trim().length > 1000) problems.push(`Row ${at}: the interpretation has at most 1,000 characters.`);
    if (start === null || end === null) problems.push(`Row ${at}: the band starts and ends at a number.`);
    else if (start > end) problems.push(`Row ${at}: the band starts after it ends.`);
    else bands.push({ row: at, start, end });
    if (score !== null && label && start !== null && end !== null) {
      levels.push({ score, label, interpretation: row.interpretation.trim(), band_start: start, band_end: end });
    }
  });
  const ordered = [...bands].sort((a, b) => a.start - b.start);
  for (let i = 1; i < ordered.length; i += 1) {
    if (ordered[i - 1].end > ordered[i].start) problems.push(`Row ${ordered[i].row}: its band overlaps the band of row ${ordered[i - 1].row}.`);
  }
  return { levels: problems.length ? null : levels.sort((a, b) => a.score - b.score), problems };
}

/** Whether the rows say something other than `saved` (order aside). */
export function changed(rows: Draft[], saved: RatingLevel[]): boolean {
  const key = (level: { score: string | number; label: string; interpretation: string; band_start: string | number; band_end: string | number }) =>
    [String(level.score).trim(), level.label.trim(), level.interpretation.trim(), Number(level.band_start), Number(level.band_end)].join("\u0000");
  const a = rows.map(key).sort();
  const b = saved.map(key).sort();
  return a.length !== b.length || a.some((value, index) => value !== b[index]);
}
