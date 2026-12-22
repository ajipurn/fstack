/** How a provider's models map onto pui's ModelPicker. */
import { MODEL_MARKS, modelMark, type ModelMarkKey } from "@/components/pui/model-marks/model-marks";
import type { Effort, PickerMark, PickerModel, PickerProvider } from "@/components/pui/blocks/model-picker/model-picker";
import { platformOf, type Platform } from "../lib/platforms";
import type { Provider, ProviderKind, ProviderModel } from "../lib/types";

/** What a request runs on: a provider and one of its models. */
export type ModelRef = { provider: string; model: string };

/** A model the provider lists, before its catalog facts have loaded. */
export const bare = (id: string): ProviderModel => ({ id, name: null, context: null, input: null, output: null, reasoning: false });

/** The picker's id for a model on a provider: two providers can list the same model id.
 *  Provider ids are uuids, so the first ":" ends one; a model id may hold more. */
export const pickerId = ({ provider, model }: ModelRef) => `${provider}:${model}`;

export function modelRefOf(id: string): ModelRef {
  const cut = id.indexOf(":");
  return { provider: id.slice(0, cut), model: id.slice(cut + 1) };
}

/** The reasoning efforts the backend sends (`ModelSpec.effort` in `app/llm/backends.py`). */
export const EFFORT_LEVELS: Effort[] = ["low", "medium", "high"];

/** The effort a reasoning model takes on a provider of `kind`, and the level it thinks at when
 *  none is sent; none where the backend sends no effort (Gemini before 3, Bedrock models other
 *  than Claude and Nova). */
export function effortOf(kind: ProviderKind, id: string): PickerModel["effort"] {
  const at = (level: Effort) => ({ levels: EFFORT_LEVELS, default: level });
  if (kind === "openai") return at("medium");
  if (kind === "anthropic") return at("high");
  if (kind === "google") return /gemini-([3-9]|\d\d)/.test(id) ? at("high") : undefined;
  return /claude/.test(id) ? at("high") : /nova/.test(id) ? at("medium") : undefined;
}

/** The picker's models for one provider. A model the catalog doesn't name goes by its id; one
 *  it does shows the id under the name. A price or context the catalog lacks stays out, so the
 *  picker says "Unpriced" or "Unknown", never $0.00. With the provider's `kind`, a model its
 *  catalog says reasons offers an Effort. */
export function pickerModels(providerId: string, models: ProviderModel[], kind?: ProviderKind): PickerModel[] {
  return models.map(({ id, name, context, input, output, reasoning }) => ({
    id: pickerId({ provider: providerId, model: id }),
    name: name ?? id,
    provider: providerId,
    // Its maker's logo (Claude, GPT, Llama…), read from the id; else it wears its provider's.
    mark: modelMark(id),
    blurb: name && name !== id ? id : undefined,
    context: context ?? undefined,
    price: input === null && output === null ? undefined : { input: input ?? undefined, output: output ?? undefined },
    effort: reasoning && kind ? effortOf(kind, id) : undefined,
  }));
}

/** The logo of each platform pui draws one for. */
const PLATFORM_MARK: Record<Exclude<Platform, "compatible">, ModelMarkKey> = {
  openai: "openai",
  anthropic: "anthropic",
  bedrock: "bedrock",
  gemini: "gemini",
  "workers-ai": "workers-ai",
  foundry: "azure-ai",
};

/** A provider's logo: its platform's, or its initial for an endpoint pui has no logo for (one
 *  compatible with OpenAI's or Anthropic's API elsewhere). Drawn in 24 × 24; size it with
 *  `className`. The same name always gets the same component, so it can render in a list. */
export function providerMark(provider: Pick<Provider, "name" | "kind" | "base_url">): PickerMark {
  const platform = platformOf(provider);
  return platform === "compatible" ? letterMark(provider.name) : MODEL_MARKS[PLATFORM_MARK[platform]];
}

const letters = new Map<string, PickerMark>();

/** A mark of the provider's initial, drawn in `currentColor`. */
export function letterMark(name: string): PickerMark {
  const letter = name.trim().charAt(0).toUpperCase() || "?";
  const known = letters.get(letter);
  if (known) return known;
  const mark: PickerMark = function LetterMark({ className, style }) {
    return (
      <svg viewBox="0 0 16 16" className={className} style={style} aria-hidden="true">
        <rect x="0.75" y="0.75" width="14.5" height="14.5" rx="4" fill="none" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.5" />
        <text x="8" y="11.25" textAnchor="middle" fontSize="9" fontWeight="600" fill="currentColor">
          {letter}
        </text>
      </svg>
    );
  };
  letters.set(letter, mark);
  return mark;
}

export function pickerProvider(provider: Pick<Provider, "id" | "name" | "kind" | "base_url">): PickerProvider {
  return { id: provider.id, name: provider.name, mark: providerMark(provider) };
}

/** Every provider's models, with the facts loaded so far (`facts[i]` is `providers[i]`'s), and
 *  the chosen model listed under its provider even when the list lacks it (an id typed in). */
export function catalogModels(providers: Provider[], facts: (ProviderModel[] | undefined)[], value: ModelRef): PickerModel[] {
  return providers.flatMap((provider, i) => {
    const listed = facts[i] ?? provider.models.map(bare);
    const chosen = provider.id === value.provider && value.model !== "" && !listed.some((m) => m.id === value.model);
    return pickerModels(provider.id, chosen ? [...listed, bare(value.model)] : listed, provider.kind);
  });
}
