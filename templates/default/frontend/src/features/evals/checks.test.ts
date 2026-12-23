import { expect, it } from "vitest";
import { candidateNames, caseLabel, checkProblem, describeCheck, usesExpected, variablesOf } from "./checks";
import type { Eval, RunCandidate } from "./types";

const candidate = (patch: Partial<RunCandidate>): RunCandidate => ({
  id: "c",
  position: 0,
  version_id: "v1",
  version: 1,
  draft: false,
  digest: "",
  provider: "OpenAI",
  model: "mini",
  reasoning_effort: null,
  ...patch,
});

it.each([
  ["one candidate", [{}], ["v1"]],
  ["versions", [{}, { version: 2, draft: true }], ["v1", "v2 draft"]],
  ["models, and their efforts", [{}, { model: "large" }, { reasoning_effort: "high" as const }], ["mini", "large", "mini · high"]],
  ["both", [{}, { version: 2 }, { model: "large" }], ["v1 · mini", "v2 · mini", "v1 · large"]],
  ["providers", [{}, { provider: "Azure" }], ["v1 · mini · OpenAI", "v1 · mini · Azure"]],
])("names candidates by what tells them apart: %s", (_, candidates, names) => {
  expect(candidateNames(candidates.map(candidate))).toEqual(names);
});

const version = (id: string, number: number, status: "draft" | "published" | "retired", variables: string[]) => ({ id, version: number, status, note: "", variables });
const prompt = (active: string | null, ...versions: Eval["prompt"]["versions"]): Eval["prompt"] => ({ name: "P", active_version_id: active, versions });

it("asks a case for the variables of the active version and the draft, and keeps the others it has", () => {
  const versions = [version("v3", 3, "draft", ["text", "tone"]), version("v2", 2, "published", ["text"]), version("v1", 1, "published", ["old"])];
  expect(variablesOf(prompt("v2", ...versions))).toEqual(["text", "tone"]);
  expect(variablesOf(prompt("v2", ...versions), { old: "x", text: "y" })).toEqual(["text", "tone", "old"]);
  // A prompt that was never published, or whose draft went: its newest version's.
  expect(variablesOf(prompt(null, versions[2]))).toEqual(["old"]);
});

it("says what a check is and when the form can't save it", () => {
  expect(describeCheck({ kind: "contains", value: "Rp" })).toBe("Contains “Rp”");
  expect(describeCheck({ kind: "contains", value: "" })).toBe("Contains the expected answer");
  expect(describeCheck({ kind: "judge", value: "It is polite." })).toBe("It is polite.");
  expect(checkProblem({ kind: "judge", value: " " })).toBeTruthy();
  expect(checkProblem({ kind: "contains", value: "" })).toBeUndefined();
  expect(checkProblem({ kind: "equals", value: "" })).toBeUndefined();
  expect(usesExpected({ kind: "contains", value: "x" })).toBe(false);
  expect(usesExpected({ kind: "fields", value: "" })).toBe(true);
});

it("calls a case by its name, else its first text, else its place", () => {
  expect(caseLabel({ name: "Refund", position: 1, variables: { text: "Hi" } })).toBe("Refund");
  expect(caseLabel({ name: "", position: 1, variables: { tone: " ", text: " Hi" } })).toBe("Hi");
  expect(caseLabel({ name: "", position: 4, variables: {} })).toBe("Case 4");
});
