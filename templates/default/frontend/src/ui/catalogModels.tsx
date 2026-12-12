/** How a provider's models map onto pui's ModelPicker (`pui/model-picker`). */
import type { PickerMark, PickerModel, PickerProvider } from "pui/model-picker";
import type { Provider, ProviderModel } from "../lib/types";

/** What a request runs on: a provider and one of its models. */
export type ModelRef = { provider: string; model: string };

/** A model the provider lists, before its catalog facts have loaded. */
export const bare = (id: string): ProviderModel => ({ id, name: null, context: null, input: null, output: null });

/** The picker's id for a model on a provider: two providers can list the same model id.
 *  Provider ids are uuids, so the first ":" ends one; a model id may hold more. */
export const pickerId = ({ provider, model }: ModelRef) => `${provider}:${model}`;

export function modelRefOf(id: string): ModelRef {
  const cut = id.indexOf(":");
  return { provider: id.slice(0, cut), model: id.slice(cut + 1) };
}

/** The picker's models for one provider. A model the catalog doesn't name goes by its id; one
 *  it does shows the id under the name. A price or context the catalog lacks stays out, so the
 *  picker says "Unpriced" or "Unknown", never $0.00. */
export function pickerModels(providerId: string, models: ProviderModel[]): PickerModel[] {
  return models.map(({ id, name, context, input, output }) => ({
    id: pickerId({ provider: providerId, model: id }),
    name: name ?? id,
    provider: providerId,
    blurb: name && name !== id ? id : undefined,
    context: context ?? undefined,
    price: input === null && output === null ? undefined : { input: input ?? undefined, output: output ?? undefined },
  }));
}

/** The provider's mark: its initial, drawn in `currentColor` (fstack ships no provider logos). */
export function letterMark(name: string): PickerMark {
  const letter = name.trim().charAt(0).toUpperCase() || "?";
  return function LetterMark({ className, style }) {
    return (
      <svg viewBox="0 0 16 16" className={className} style={style} aria-hidden="true">
        <rect x="0.75" y="0.75" width="14.5" height="14.5" rx="4" fill="none" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.5" />
        <text x="8" y="11.25" textAnchor="middle" fontSize="9" fontWeight="600" fill="currentColor">
          {letter}
        </text>
      </svg>
    );
  };
}

export function pickerProvider(provider: { id: string; name: string }): PickerProvider {
  return { id: provider.id, name: provider.name, mark: letterMark(provider.name) };
}

/** Every provider's models, with the facts loaded so far (`facts[i]` is `providers[i]`'s), and
 *  the chosen model listed under its provider even when the list lacks it (an id typed in). */
export function catalogModels(providers: Provider[], facts: (ProviderModel[] | undefined)[], value: ModelRef): PickerModel[] {
  return providers.flatMap((provider, i) => {
    const listed = facts[i] ?? provider.models.map(bare);
    const chosen = provider.id === value.provider && value.model !== "" && !listed.some((m) => m.id === value.model);
    return pickerModels(provider.id, chosen ? [...listed, bare(value.model)] : listed);
  });
}
