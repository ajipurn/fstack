/**
 * Configure → Weights: a weight set's arithmetic. Weights are per mille (1000 = 100.0%), one
 * per instrument in the instruments' order, and a set always sums to 1000: the last
 * instrument takes "the rest" (1000 minus the others), so it is never set on its own. Each
 * other one runs from 0 to what the others leave it.
 */
import type { FrameworkCompetency, LevelWeights, WeightSet } from "./types";

export const TOTAL = 1000;
/** The slider's step, in percent: a typed value can be finer (0.1%). */
export const SLIDER_STEP = 1;

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** 1000 minus every weight but the last: what the last instrument gets. */
export function rest(values: readonly number[]): number {
  return TOTAL - sum(values.slice(0, -1));
}

/** The most the weight at `index` (not the last) can be: 1000 minus the others but the rest. */
export function room(values: readonly number[], index: number): number {
  return TOTAL - sum(values.slice(0, -1)) + (values[index] ?? 0);
}

/**
 * The set with the weight at `index` set to `value` (rounded to a whole per mille, clamped to
 * 0 – room), and the last instrument's rest following. The last can't be set: the set comes
 * back as it was.
 */
export function setWeight(values: readonly number[], index: number, value: number): number[] {
  if (index < 0 || index >= values.length - 1 || !Number.isFinite(value)) return [...values];
  const next = [...values];
  next[index] = clamp(Math.round(value), 0, room(values, index));
  next[next.length - 1] = rest(next);
  return next;
}

/**
 * A stored set as weights in the instruments' order: an instrument it leaves out is 0, and
 * the last takes the rest. A set that doesn't sum to 1000 (an instrument removed or added
 * since) is cut from the end so it does.
 */
export function toValues(set: WeightSet | null | undefined, codes: readonly string[]): number[] {
  if (!codes.length) return [];
  let left = TOTAL;
  const values = codes.map((code, index) => {
    if (index === codes.length - 1) return 0;
    const value = Math.min(clamp(Math.round(set?.[code] ?? 0), 0, TOTAL), left);
    left -= value;
    return value;
  });
  values[values.length - 1] = left;
  return values;
}

/** Weights as the API takes a set: instrument code → per mille, the 0s left out. */
export function toSet(values: readonly number[], codes: readonly string[]): WeightSet {
  const set: WeightSet = {};
  codes.forEach((code, index) => {
    if (values[index] > 0) set[code] = values[index];
  });
  return set;
}

/** A new set: an even split in whole percent where it can, the last taking the rest. */
export function even(count: number): number[] {
  if (count <= 0) return [];
  const each = Math.floor(TOTAL / count / 10) * 10;
  return Array.from({ length: count }, (_, index) => (index === count - 1 ? TOTAL - each * (count - 1) : each));
}

/** Per mille as a percent: 1000 → "100%", 333 → "33.3%", 5 → "0.5%". */
export function percent(value: number): string {
  return `${formatPercent(value)}%`;
}

/** Per mille as percent digits, the way the typed field shows them: 333 → "33.3", 400 → "40". */
export function formatPercent(value: number): string {
  return (Math.round(value) / 10).toFixed(1).replace(/\.0$/, "");
}

/** A typed percent ("33.3", "33,3 %") as per mille, rounded to 0.1%; null when it isn't a number. */
export function parsePercent(text: string): number | null {
  const clean = text.replace(/%/g, "").replace(",", ".").trim();
  if (!clean) return null;
  const value = Number(clean);
  return Number.isFinite(value) ? Math.round(value * 10) : null;
}

/** A share of a score (0–1) as a percent to 0.1: 0.4 → "40%", 1 / 3 → "33.3%". */
export const share = (used: number) => percent(used * TOTAL);

// ── a level's draft ─────────────────────────────────────────────────────────

/** A competency's or key action's set: `custom` off keeps the values until the save, so
 *  turning it on again brings them back. */
export type SetDraft = { custom: boolean; values: number[] };

/** Configure → Weights as edited: one save for the whole level. */
export type LevelDraft = {
  /** The revision the edits started from: the save names it. */
  revision: number;
  colour_value: string;
  neutral_band: string;
  default: number[] | null;
  competencies: Record<string, SetDraft>;
  key_actions: Record<string, SetDraft>;
};

export const codesOf = (level: Pick<LevelWeights, "instruments">) => level.instruments.map((instrument) => instrument.code);

export function toDraft(level: LevelWeights): LevelDraft {
  const codes = codesOf(level);
  const sets = (stored: Record<string, WeightSet>) =>
    Object.fromEntries(Object.entries(stored).map(([code, set]) => [code, { custom: true, values: toValues(set, codes) }]));
  return {
    revision: level.revision,
    colour_value: String(level.colour_value),
    neutral_band: String(level.neutral_band),
    default: level.default ? toValues(level.default, codes) : null,
    competencies: sets(level.competencies),
    key_actions: sets(level.key_actions),
  };
}

/** Where a key action's weights come from now: its own set, else its competency's, else the default. */
export function effective(
  draft: Pick<LevelDraft, "default" | "competencies" | "key_actions">,
  competency: string,
  keyAction?: string,
): { from: "key_action" | "competency" | "default" | null; values: number[] | null } {
  const own = keyAction ? draft.key_actions[keyAction] : undefined;
  if (own?.custom) return { from: "key_action", values: own.values };
  const theirs = draft.competencies[competency];
  if (theirs?.custom) return { from: "competency", values: theirs.values };
  return draft.default ? { from: "default", values: draft.default } : { from: null, values: null };
}

const number = (text: string) => (text.trim() === "" ? Number.NaN : Number(text.replace(",", ".")));

/** What is wrong with the level's parameters (the API checks the same). */
export function problems(draft: Pick<LevelDraft, "colour_value" | "neutral_band">): string[] {
  const found: string[] = [];
  const colour = number(draft.colour_value);
  const band = number(draft.neutral_band);
  const colourOk = Number.isFinite(colour) && colour > 0 && colour <= 1;
  if (!colourOk) found.push("The colour value is above 0, at most 1.");
  if (!Number.isFinite(band) || band < 0 || band >= 1) found.push("The neutral band is from 0 up to (not including) 1.");
  else if (colourOk && band >= colour) found.push("The neutral band is below the colour value.");
  return found;
}

/** The draft as the API takes it (no revision or reviewer yet): only the framework's custom sets. */
export function toBody(draft: LevelDraft, codes: readonly string[], framework: readonly FrameworkCompetency[]) {
  const competencies: Record<string, WeightSet> = {};
  const keyActions: Record<string, WeightSet> = {};
  for (const competency of framework) {
    const own = draft.competencies[competency.code];
    if (own?.custom) competencies[competency.code] = toSet(own.values, codes);
    for (const action of competency.key_actions) {
      const set = draft.key_actions[action.code];
      if (set?.custom) keyActions[action.code] = toSet(set.values, codes);
    }
  }
  return {
    colour_value: number(draft.colour_value),
    neutral_band: number(draft.neutral_band),
    default: draft.default ? toSet(draft.default, codes) : null,
    competencies,
    key_actions: keyActions,
  };
}

/** Whether the draft saves something other than what `level` holds. */
export function changed(draft: LevelDraft, level: LevelWeights): boolean {
  const codes = codesOf(level);
  return stable(toBody(draft, codes, level.framework)) !== stable(toBody(toDraft(level), codes, level.framework));
}

/** JSON with sorted keys: two equal objects give the same text. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : item,
  );
}
