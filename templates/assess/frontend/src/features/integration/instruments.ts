/** Configure → Instruments: the list as edited, and the checks the API makes (services/integration/instruments.py). */
import type { Instrument, InstrumentInput, Kind, Scope } from "./types";

export const MAX_INSTRUMENTS = 50;
/** The library's code pattern, on the upper-cased code. */
const CODE = /^[A-Z0-9][A-Z0-9._-]{0,39}$/;
const BOUND = 1000;

/** An instrument as typed: a level instrument's bounds stay strings until it is saved. */
export type InstrumentDraft = {
  key: string;
  code: string;
  name: string;
  description: string;
  scope: Scope;
  kind: Kind;
  required: boolean;
  level_min: string;
  level_max: string;
  red_to: string;
  green_from: string;
  /** Participants with results of it, as saved: while any, it stays, with its code, scope and kind. */
  participants: number;
  /** The code it was saved under; null for a new one. */
  saved: string | null;
};

let next = 0;
const newKey = () => `instrument-${++next}`;
const text = (value: number | null) => (value === null ? "" : String(value));

export function toDrafts(instruments: Instrument[]): InstrumentDraft[] {
  return instruments.map((instrument) => ({
    key: newKey(),
    code: instrument.code,
    name: instrument.name,
    description: instrument.description ?? "",
    scope: instrument.scope,
    kind: instrument.kind,
    required: instrument.required,
    level_min: text(instrument.level_min),
    level_max: text(instrument.level_max),
    red_to: text(instrument.red_to),
    green_from: text(instrument.green_from),
    participants: instrument.participants,
    saved: instrument.code,
  }));
}

/** A new instrument: assessed per key action, a colour, required. */
export function blankDraft(): InstrumentDraft {
  return {
    key: newKey(),
    code: "",
    name: "",
    description: "",
    scope: "key_action",
    kind: "colour",
    required: true,
    level_min: "1",
    level_max: "5",
    red_to: "2",
    green_from: "4",
    participants: 0,
    saved: null,
  };
}

const whole = (value: string): number | null => {
  const found = value.trim() === "" ? Number.NaN : Number(value);
  return Number.isInteger(found) ? found : null;
};

/** The draft as the API takes it; only a level instrument has bounds. */
export function toInput(draft: InstrumentDraft): InstrumentInput {
  const level = draft.kind === "level";
  return {
    code: draft.code.trim().toUpperCase(),
    name: draft.name.trim(),
    description: draft.description.trim(),
    scope: draft.scope,
    kind: draft.kind,
    required: draft.required,
    level_min: level ? whole(draft.level_min) : null,
    level_max: level ? whole(draft.level_max) : null,
    red_to: level ? whole(draft.red_to) : null,
    green_from: level ? whole(draft.green_from) : null,
  };
}

/** What is wrong with one instrument; `others` are the rest of the list, for a code used twice. */
export function checkDraft(draft: InstrumentDraft, others: InstrumentDraft[] = []): string[] {
  const found: string[] = [];
  const input = toInput(draft);
  if (!CODE.test(input.code)) found.push("The code is letters, digits, dots, dashes or underscores (at most 40), starting with a letter or digit.");
  else if (others.some((other) => other.key !== draft.key && toInput(other).code === input.code)) found.push(`Another instrument has the code ${input.code}.`);
  if (!input.name) found.push("The name is empty.");
  if (input.name.length > 160) found.push("The name has at most 160 characters.");
  if (input.description.length > 1000) found.push("The description has at most 1,000 characters.");
  if (draft.kind === "level") {
    const { level_min: low, level_max: high, red_to: red, green_from: green } = input;
    if (low === null || high === null || red === null || green === null) found.push("A level instrument's range and colour levels are whole numbers.");
    else if ([low, high, red, green].some((value) => Math.abs(value) > BOUND)) found.push(`The levels run from −${BOUND} to ${BOUND}.`);
    else if (!(low <= red && red < green && green <= high)) found.push("The levels run lowest ≤ red up to < green from ≤ highest.");
  }
  return found;
}

/** Every instrument's problems, named by its place in the list. */
export function checkAll(drafts: InstrumentDraft[]): string[] {
  const found = drafts.flatMap((draft, index) => checkDraft(draft, drafts).map((problem) => `Instrument ${index + 1} (${draft.code || "no code"}): ${problem}`));
  if (drafts.length > MAX_INSTRUMENTS) found.unshift(`At most ${MAX_INSTRUMENTS} instruments.`);
  return found;
}

/** Whether the list says something other than `saved`, order included. */
export function changed(drafts: InstrumentDraft[], saved: Instrument[]): boolean {
  const ours = drafts.map(toInput);
  const theirs = toDrafts(saved).map(toInput);
  return JSON.stringify(ours) !== JSON.stringify(theirs);
}

/** The list with the item at `index` moved by `by` places (kept inside the list). */
export function move<T>(list: T[], index: number, by: number): T[] {
  const to = Math.max(0, Math.min(list.length - 1, index + by));
  if (to === index) return list;
  const out = [...list];
  const [item] = out.splice(index, 1);
  out.splice(to, 0, item);
  return out;
}

/** A level instrument's bands in words: "Levels 1–5 · red ≤ 2 · green ≥ 4". */
export function bands(input: Pick<InstrumentInput, "level_min" | "level_max" | "red_to" | "green_from">): string {
  return `Levels ${input.level_min}–${input.level_max} · red ≤ ${input.red_to} · green ≥ ${input.green_from}`;
}

export const KIND_HINT: Record<Kind, string> = {
  colour: "Green, yellow or red (+, / or -).",
  level: "A whole number on a range; its bands give the colour.",
  score: "A number from −1 to 1: its own points.",
};

export const SCOPE_HINT: Record<Scope, string> = {
  key_action: "A result per key action.",
  competency: "One result per competency, for each of its key actions.",
};
