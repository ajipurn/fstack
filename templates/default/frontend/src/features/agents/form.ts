import type { Effort } from "@/components/pui/blocks/model-picker/model-picker";
import type { AgentSettings } from "./types";

/** An agent's settings as its form holds them: numbers as typed, "" for the model's default. */
export type AgentForm = {
  name: string;
  description: string;
  provider_id: string;
  model: string;
  tools: string[];
  max_turns: string;
  temperature: string;
  max_tokens: string;
  effort: Effort | null;
};

export const EMPTY_FORM: AgentForm = {
  name: "",
  description: "",
  provider_id: "",
  model: "",
  tools: [],
  max_turns: "8",
  temperature: "",
  max_tokens: "",
  effort: null,
};

export function formOf(agent: AgentSettings): AgentForm {
  return {
    name: agent.name,
    description: agent.description,
    provider_id: agent.provider_id,
    model: agent.model,
    tools: agent.tools,
    max_turns: String(agent.max_turns),
    temperature: agent.temperature === null ? "" : String(agent.temperature),
    max_tokens: agent.max_tokens === null ? "" : String(agent.max_tokens),
    effort: agent.reasoning_effort,
  };
}

export function settingsOf(form: AgentForm): AgentSettings {
  return {
    name: form.name.trim(),
    description: form.description.trim(),
    provider_id: form.provider_id,
    model: form.model.trim(),
    tools: form.tools,
    max_turns: Number(form.max_turns),
    temperature: form.temperature.trim() === "" ? null : Number(form.temperature),
    max_tokens: form.max_tokens.trim() === "" ? null : Number(form.max_tokens),
    reasoning_effort: form.effort,
  };
}

const whole = (value: string, min: number, max: number) => /^\d+$/.test(value.trim()) && Number(value) >= min && Number(value) <= max;

/** What is wrong with each field that has a value; empty when it can be saved as typed.
 * A required field left blank is `missing`, not wrong: the form just can't be sent yet. */
export function formProblems(form: AgentForm): { missing: boolean; fields: Partial<Record<keyof AgentForm, string>> } {
  const fields: Partial<Record<keyof AgentForm, string>> = {};
  if (form.name.trim().length > 160) fields.name = "160 characters at most.";
  if (form.description.trim().length > 500) fields.description = "500 characters at most.";
  if (form.max_turns.trim() !== "" && !whole(form.max_turns, 1, 20)) fields.max_turns = "A whole number from 1 to 20.";
  const temperature = Number(form.temperature);
  if (form.temperature.trim() !== "" && !(temperature >= 0 && temperature <= 2)) fields.temperature = "From 0 to 2.";
  if (form.max_tokens.trim() !== "" && !whole(form.max_tokens, 1, 1_000_000)) fields.max_tokens = "A whole number, 1 or more.";
  const missing = !form.name.trim() || !form.provider_id || !form.model.trim() || !form.max_turns.trim();
  return { missing, fields };
}

const comparable = (form: AgentForm) => JSON.stringify({ ...settingsOf(form), tools: [...form.tools].sort() });

export function sameForm(a: AgentForm, b: AgentForm): boolean {
  return comparable(a) === comparable(b);
}
