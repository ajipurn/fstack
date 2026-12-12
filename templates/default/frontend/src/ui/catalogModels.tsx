/** How a provider's models map onto pui's ModelPicker (`pui/model-picker`). */
import type { PickerMark, PickerModel, PickerProvider } from "pui/model-picker";
import type { ProviderModel } from "../lib/types";

/** A model the provider lists, before its catalog facts have loaded. */
export const bare = (id: string): ProviderModel => ({ id, name: null, context: null, input: null, output: null });

/** The picker's models. A model the catalog doesn't name goes by its id; one it does shows the
 *  id under the name. A price or context the catalog lacks stays out, so the picker says
 *  "Unpriced" or "Unknown", never $0.00, and the summary says how its calls are recorded. */
export function pickerModels(providerId: string, models: ProviderModel[]): PickerModel[] {
  return models.map(({ id, name, context, input, output }) => {
    const priced = input !== null || output !== null;
    return {
      id,
      name: name ?? id,
      provider: providerId,
      blurb: name && name !== id ? id : undefined,
      description: priced ? "Its calls are recorded with their cost, at the catalog's prices." : "The catalog has no price for it, so its calls are recorded unpriced.",
      context: context ?? undefined,
      price: priced ? { input: input ?? undefined, output: output ?? undefined } : undefined,
    };
  });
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
