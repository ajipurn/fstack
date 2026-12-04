// Structured output, keyed by prompt. A prompt listed in OUTPUTS must answer with JSON that
// matches its schema: the schema is appended to the system prompt, the reply is validated,
// and one correction round-trip is attempted. Every other prompt returns plain text.
//
// Add a prompt in the dashboard (Prompts → Create) or as `prompts/<key>.md` followed by
// `make seed`; list it here only if code needs typed data back:
//
//   const Summary = z.object({
//     title: z.string().describe("Short headline, at most 8 words"),
//     key_points: z.array(z.string()).max(8).describe("3-5 bullet points"),
//   });
//   export const OUTPUTS: Record<string, z.ZodType> = { summarize: Summary };
//
// Works with every provider kind: no provider JSON mode is needed.
import { z } from "zod";

export const OUTPUTS: Record<string, z.ZodType> = {};

export class OutputInvalid extends Error {
  constructor(readonly feedback: string) {
    super(feedback);
  }
}

export const jsonSchema = (schema: z.ZodType) => z.toJSONSchema(schema) as Record<string, unknown>;

export function schemaInstructions(schema: z.ZodType) {
  return "\n\nRespond with a single JSON object only — no prose, no code fences. " +
    "It must validate against this JSON Schema:\n" + JSON.stringify(jsonSchema(schema));
}

/** The JSON inside a ```json fence, or from the first `{` to the last `}`. */
export function extractJson(text: string) {
  const trimmed = text.trim();
  const newline = trimmed.indexOf("\n");
  if (trimmed.startsWith("```") && trimmed.endsWith("```") && newline !== -1 && newline < trimmed.length - 3) {
    const opener = trimmed.slice(3, newline).trim().toLowerCase();
    if (opener === "" || opener === "json") return trimmed.slice(newline + 1, -3).replace(/\n$/, "");
  }
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  return start >= 0 && start < end ? text.slice(start, end + 1) : text;
}

export function parse(schema: z.ZodType, text: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(extractJson(text));
  } catch (error) {
    throw new OutputInvalid("root: Invalid JSON: " + (error instanceof Error ? error.message : String(error)));
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new OutputInvalid(parsed.error.issues.slice(0, 8)
      .map((issue) => (issue.path.map(String).join(".") || "root") + ": " + issue.message).join("; "));
  }
  return parsed.data as Record<string, unknown>;
}

export const correction = (feedback: string) =>
  `\n\nYour previous answer was rejected: ${feedback}\nAnswer again with corrected JSON only.`;
