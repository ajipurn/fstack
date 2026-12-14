/** What the Playground sends besides the conversation: shared by the prompt editor, the
 *  toolbar and both lanes of a comparison. */

/** An example turn the prompt sends before the conversation, every time (few-shot). */
export type PromptMessage = { id: string; role: "user" | "assistant"; content: string };

export type ChatSettings = {
  system: string;
  /** The prompt version the system message came from, until it is edited. */
  version: { id: string; key: string; version: number } | null;
  /** Example turns sent before the conversation. */
  examples: PromptMessage[];
  tools: string[];
  /** Each variable's value, by name. */
  variables: Record<string, string>;
  /** Variables added by name, besides the {{names}} the messages use. */
  declared: string[];
  temperature: string;
  maxTokens: string;
  retries: string;
};

/** A variable's name: what `{{name}}` takes. */
export const VARIABLE = /^[a-z][a-z0-9_]*$/;

/** The parameters every request takes. Temperature and Max tokens may be unset (the model's
 *  own, not sent); Retries is always a number, 2 until changed. Steps count from `min`, so
 *  Max tokens steps by 1, with PageUp/PageDown for 1024 at a time. */
export const PARAMETERS = [
  { key: "temperature", label: "Temperature", min: 0, max: 2, step: 0.1, emptyStart: 1 },
  { key: "maxTokens", label: "Max tokens", min: 1, max: 1_000_000, step: 1, largeStep: 1024, emptyStart: 4096 },
] as const;
export const RETRIES = { key: "retries", label: "Retries", min: 0, max: 5, step: 1, fallback: 2 } as const;

export const TOOL_NAMES: Record<string, string> = { current_time: "Current time", usage_summary: "Usage summary" };
