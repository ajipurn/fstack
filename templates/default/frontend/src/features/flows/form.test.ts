import { expect, it } from "vitest";
import { draftOf, inputFields, inputOf } from "./form";

/** As pydantic writes a model's JSON schema: `text: str`, `points: int = Field(3, ge=1, le=10)`,
 *  `temperature: float | None = None`, `strict: bool = False`, `tags: list[str] = []`. */
const SCHEMA = {
  title: "DigestInput",
  type: "object",
  properties: {
    text: { title: "Text", type: "string", description: "What to digest." },
    points: { title: "Points", type: "integer", minimum: 1, maximum: 10, default: 3 },
    temperature: { anyOf: [{ type: "number" }, { type: "null" }], default: null, title: "Temperature" },
    strict: { title: "Strict", type: "boolean", default: false },
    tags: { title: "Tags", type: "array", items: { type: "string" }, default: [] },
  },
  required: ["text"],
};

it("gives each property of the input a field of its type, in the schema's order", () => {
  const fields = inputFields(SCHEMA);
  expect(fields.map((f) => [f.name, f.title, f.kind, f.required])).toEqual([
    ["text", "Text", "text", true],
    ["points", "Points", "number", false],
    ["temperature", "Temperature", "number", false],
    ["strict", "Strict", "boolean", false],
    ["tags", "Tags", "json", false],
  ]);
  expect(fields[0].description).toBe("What to digest.");
  expect(fields[1]).toMatchObject({ integer: true, min: 1, max: 10, step: 1 });
  // A number takes two decimals unless its schema says its step (`multipleOf`).
  expect(fields[2]).toMatchObject({ integer: false, min: -Infinity, max: Infinity, step: 0.01 });
});

it("opens at the schema's defaults, and can't be sent until the required fields are in", () => {
  const fields = inputFields(SCHEMA);
  const draft = draftOf(fields);
  expect(draft).toEqual({ text: "", points: 3, temperature: null, strict: false, tags: "[]" });
  expect(inputOf(fields, draft).missing).toBe(true);
  expect(inputOf(fields, { ...draft, text: "   " }).missing).toBe(true);
});

it("sends what the form holds, and leaves a blank optional field to the flow's default", () => {
  const fields = inputFields(SCHEMA);
  const draft = { ...draftOf(fields), text: "Quarterly notes", strict: true, tags: '["ops", "q3"]' };
  expect(inputOf(fields, draft)).toEqual({
    input: { text: "Quarterly notes", points: 3, strict: true, tags: ["ops", "q3"] },
    missing: false,
    problems: {},
  });
  expect(inputOf(fields, { ...draft, temperature: 0.4, points: null, tags: "" }).input).toEqual({ text: "Quarterly notes", temperature: 0.4, strict: true });
});

it("names the field whose JSON doesn't parse", () => {
  const fields = inputFields(SCHEMA);
  expect(inputOf(fields, { ...draftOf(fields), text: "x", tags: "[ops]" }).problems).toEqual({ tags: "Not valid JSON." });
});

it("sends an empty input for a flow that takes nothing", () => {
  const fields = inputFields({ title: "Empty", type: "object", properties: {} });
  expect(fields).toEqual([]);
  expect(inputOf(fields, draftOf(fields))).toEqual({ input: {}, missing: false, problems: {} });
});
