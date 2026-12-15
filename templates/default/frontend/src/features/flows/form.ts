/** A flow's input as a form: the fields its JSON schema (pydantic's `model_json_schema()`)
 * names, what each holds while it is edited, and the input that is sent. */

type FieldBase = { name: string; title: string; description: string | undefined; required: boolean };

/** A property of the input, with what it holds as the form opens (`initial`: its schema's
 * default, else empty). A string is a text field, a number or integer a number field (within
 * its `minimum` and `maximum`, by its `multipleOf`), a boolean a switch, and any other type (an
 * array, an object, a choice of types) JSON typed in. */
export type InputField =
  | (FieldBase & { kind: "text"; initial: string })
  | (FieldBase & { kind: "number"; initial: number | null; integer: boolean; min: number; max: number; step: number })
  | (FieldBase & { kind: "boolean"; initial: boolean })
  | (FieldBase & { kind: "json"; initial: string });

/** What each field holds by name: text and JSON as typed, a number or null (empty), a boolean. */
export type InputDraft = Record<string, string | number | boolean | null>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The schema that says what a property holds: itself, or the one type besides null that an
 * `anyOf` allows (pydantic's `str | None`). */
function shapeOf(property: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(property.anyOf)) return property;
  const kinds = property.anyOf.filter(isRecord).filter((option) => option.type !== "null");
  return kinds.length === 1 ? kinds[0] : property;
}

const numberOr = (value: unknown, fallback: number) => (typeof value === "number" ? value : fallback);

/** The input's fields, in the schema's order. */
export function inputFields(schema: Record<string, unknown>): InputField[] {
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  return Object.entries(properties).map(([name, property]): InputField => {
    const outer = isRecord(property) ? property : {};
    const base: FieldBase = {
      name,
      title: typeof outer.title === "string" ? outer.title : name,
      description: typeof outer.description === "string" ? outer.description : undefined,
      required: required.includes(name),
    };
    const shape = shapeOf(outer);
    const given = outer.default;
    switch (shape.type) {
      case "string":
        return { ...base, kind: "text", initial: typeof given === "string" ? given : "" };
      case "boolean":
        return { ...base, kind: "boolean", initial: given === true };
      case "integer":
      case "number": {
        const integer = shape.type === "integer";
        return {
          ...base,
          kind: "number",
          initial: typeof given === "number" ? given : null,
          integer,
          min: numberOr(shape.minimum, -Infinity),
          max: numberOr(shape.maximum, Infinity),
          // A number takes two decimals unless its schema says its step.
          step: numberOr(shape.multipleOf, integer ? 1 : 0.01),
        };
      }
      default:
        return { ...base, kind: "json", initial: given === undefined || given === null ? "" : JSON.stringify(given, null, 2) };
    }
  });
}

/** The form as it opens. */
export const draftOf = (fields: readonly InputField[]): InputDraft => Object.fromEntries(fields.map((field) => [field.name, field.initial]));

/** The input the draft makes, and what stops it from being sent. A blank field is left out (the
 * flow takes its default), or is `missing` when the field is required; `problems` names the
 * fields whose JSON doesn't parse. */
export function inputOf(
  fields: readonly InputField[],
  draft: InputDraft,
): { input: Record<string, unknown>; missing: boolean; problems: Record<string, string> } {
  const input: Record<string, unknown> = {};
  const problems: Record<string, string> = {};
  let missing = false;
  for (const field of fields) {
    const value = draft[field.name];
    if (field.kind === "boolean") {
      input[field.name] = value === true;
      continue;
    }
    const blank = field.kind === "number" ? typeof value !== "number" : typeof value !== "string" || value.trim() === "";
    if (blank) {
      missing ||= field.required;
      continue;
    }
    if (field.kind !== "json") {
      input[field.name] = value;
      continue;
    }
    try {
      input[field.name] = JSON.parse(String(value));
    } catch {
      problems[field.name] = "Not valid JSON.";
    }
  }
  return { input, missing, problems };
}
