import type { Check, Eval, EvalCase, RunCandidate } from "./types";

type Kind = Check["kind"];

/** Each kind of check: its name in the form, what it means, and its value's field, if it has one. */
export const KINDS: Record<Kind, { label: string; about: string; value?: { label: string; placeholder: string; optional?: boolean } }> = {
  equals: { label: "Equals the expected answer", about: "Word for word, or as JSON when the expected answer is an object or a list." },
  contains: {
    label: "Contains a text",
    about: "In upper or lower case.",
    value: { label: "Text", placeholder: "Blank: each case's expected answer", optional: true },
  },
  matches: { label: "Matches a pattern", about: "A regular expression, found anywhere in the answer.", value: { label: "Pattern", placeholder: "^\\d{4}-\\d{2}-\\d{2}$" } },
  fields: { label: "Has the expected JSON fields", about: "Every field of the expected answer, with its value. Others don't count." },
  judge: { label: "A model judges it", about: "It says whether the answer meets this, and why.", value: { label: "What it looks for", placeholder: "It answers in the language of the question." } },
};

/** A check in a few words, for a list, a verdict or a tooltip. */
export function describeCheck({ kind, value }: Check): string {
  switch (kind) {
    case "equals":
      return "Equals the expected answer";
    case "contains":
      return value ? `Contains “${value}”` : "Contains the expected answer";
    case "matches":
      return `Matches ${value}`;
    case "fields":
      return "Has the expected JSON fields";
    case "judge":
      return value;
    default: // a kind this dashboard doesn't know yet
      return value || kind;
  }
}

/** Why the form can't save the check yet, if it can't. */
export const checkProblem = ({ kind, value }: Check): string | undefined => {
  const field = KINDS[kind].value;
  return field && !field.optional && !value.trim() ? "Fill this in, or remove the check." : undefined;
};

/** Whether the check compares with each case's expected answer. */
export const usesExpected = ({ kind, value }: Check) => kind === "equals" || kind === "fields" || (kind === "contains" && !value.trim());

/** The variables a case fills in: the active version's and the draft's, then any others it has. */
export function variablesOf(prompt: Eval["prompt"], filled: Record<string, string> = {}): string[] {
  const used = prompt.versions.filter((version) => version.id === prompt.active_version_id || version.status === "draft");
  return [...new Set([...(used.length ? used : prompt.versions.slice(0, 1)).flatMap((version) => version.variables), ...Object.keys(filled)])];
}

/** What a case is called: its name, else the start of its first text. */
export const caseLabel = (item: Pick<EvalCase, "name" | "position" | "variables">) =>
  item.name || Object.values(item.variables).find((text) => text.trim())?.trim() || `Case ${item.position}`;

/** "v3 draft", and the model beside it. */
export const versionLabel = ({ version, draft }: Pick<RunCandidate, "version" | "draft">) => `v${version}${draft ? " draft" : ""}`;
export const modelLabel = ({ model, reasoning_effort }: Pick<RunCandidate, "model" | "reasoning_effort">) => (reasoning_effort ? `${model} · ${reasoning_effort}` : model);

/** An empty file for a spreadsheet: a column per variable, then the two others a file can have. */
export const templateCsv = (variables: string[]) => `\ufeff${[...variables, "expected answer", "case name"].join(",")}\r\n`;

/** The shortest names that tell a run's candidates apart: their versions, else their models,
 *  else both, with the provider too when that is all that differs. */
export function candidateNames(candidates: readonly RunCandidate[]): string[] {
  const full = (one: RunCandidate) => `${versionLabel(one)} · ${modelLabel(one)}`;
  for (const name of [versionLabel, modelLabel, full]) {
    const names = candidates.map(name);
    if (new Set(names).size === names.length) return names;
  }
  return candidates.map((one) => `${full(one)} · ${one.provider}`);
}
