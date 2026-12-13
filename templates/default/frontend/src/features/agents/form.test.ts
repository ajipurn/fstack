import { expect, it } from "vitest";
import { EMPTY_FORM, formOf, formProblems, sameForm, settingsOf } from "./form";

const filled = { ...EMPTY_FORM, name: "Reader", provider_id: "p1", model: "gpt-5.4-mini" };

it("can't be sent until the required fields are in, and says what is wrong with the rest", () => {
  expect(formProblems(EMPTY_FORM)).toEqual({ missing: true, fields: {} });
  expect(formProblems(filled)).toEqual({ missing: false, fields: {} });
  const { fields } = formProblems({ ...filled, max_turns: "21", temperature: "3", max_tokens: "1.5" });
  expect(Object.keys(fields).sort()).toEqual(["max_tokens", "max_turns", "temperature"]);
});

it("sends blank model settings as the model's defaults and reads them back", () => {
  const settings = settingsOf({ ...filled, name: " Reader ", temperature: "0.2" });
  expect(settings).toMatchObject({ name: "Reader", max_turns: 8, temperature: 0.2, max_tokens: null });
  expect(formOf(settings)).toEqual({ ...filled, temperature: "0.2" });
  expect(settingsOf({ ...filled, effort: "high" }).reasoning_effort).toBe("high");
  expect(settings.reasoning_effort).toBeNull(); // the model's own effort, not sent
});

it("counts the same tools in another order as no change", () => {
  expect(sameForm({ ...filled, tools: ["a", "b"] }, { ...filled, tools: ["b", "a"] })).toBe(true);
  expect(sameForm(filled, { ...filled, max_turns: "9" })).toBe(false);
});
