import { Input } from "@/components/pui/input/input";
import { ModelPicker, type Effort } from "@/components/pui/blocks/model-picker/model-picker";
import { Select } from "@/components/pui/select/select";
import { useId, useMemo } from "react";
import { useProvidersModels } from "../lib/hooks";
import type { Provider } from "../lib/types";
import { catalogModels, modelRefOf, pickerId, pickerProvider, type ModelRef } from "./catalogModels";

/**
 * The text models of `providers` in pui's ModelPicker as a form field: searchable, grouped by
 * provider under More models, each with the name, context and billed prices its catalog has
 * (`/providers/{id}/models`), and any id typed in, which runs on the chosen provider. The
 * chosen provider's first models come first. The ids show at once and the facts fill in when
 * they load; a blank model reads "Choose a model". When no provider lists a model, a plain
 * field takes an id, beside a choice of provider when there are several.
 */
export function CatalogModelPicker({
  providers,
  value,
  onValueChange,
  label = "Model",
  size = "md",
  pill = false,
  bare = false,
  id: rowId,
  effort,
  onEffortChange,
}: {
  providers: Provider[];
  value: ModelRef;
  onValueChange: (next: ModelRef) => void;
  label?: string;
  /** The pill's height, and the fields' when no provider lists a model. */
  size?: "sm" | "md";
  /** The pill alone, for a header or a toolbar (ModelPicker's inline layout): `label` names it
   *  but doesn't show, and the facts under it (context, prices) stay out. */
  pill?: boolean;
  /** The field alone, as wide as its row, for a row whose own label names it (`id` is for
   *  that label's `htmlFor`): no label of its own, and no facts under it. */
  bare?: boolean;
  id?: string;
  /** The reasoning effort; null = the model's own (not sent). A reasoning model shows an Effort
   *  row while `onEffortChange` is given, and a pick of a model without one clears it. */
  effort?: Effort | null;
  onEffortChange?: (effort: Effort | null) => void;
}) {
  const ownId = useId();
  const id = rowId ?? ownId;
  const quiet = pill || bare;
  const facts = useProvidersModels(providers.map((p) => p.id));
  const { provider: chosen, model } = value;
  const models = useMemo(() => catalogModels(providers, facts, { provider: chosen, model }), [providers, facts, chosen, model]);
  const groups = useMemo(() => providers.map(pickerProvider), [providers]);
  // Where nothing sends an effort, no model offers one.
  const plainModels = useMemo(() => models.map((m) => ({ ...m, effort: undefined })), [models]);
  const featured = useMemo(() => {
    const own = models.filter((m) => m.provider === chosen).slice(0, 4);
    return own.length ? own.map((m) => m.id) : undefined;
  }, [models, chosen]);

  if (!models.length) {
    return (
      <div className={pill ? "flex items-center gap-2" : bare ? "flex w-full items-center gap-2" : "space-y-4"}>
        {providers.length > 1 && (
          <Select
            label="Provider"
            hideLabel={quiet}
            rootClassName={pill ? "w-36" : undefined}
            size={size}
            value={value.provider}
            onValueChange={(provider) => onValueChange({ provider, model: "" })}
            options={providers.map((p) => ({ value: p.id, label: p.name }))}
          />
        )}
        <Input
          label={label}
          hideLabel={quiet}
          rootClassName={pill ? "w-48" : bare ? "min-w-0 flex-1" : undefined}
          size={size}
          description={providers.length && !quiet ? "No models loaded: type an id, or load them in Configure → Providers." : undefined}
          className="mono"
          value={value.model}
          disabled={!value.provider}
          placeholder="model id"
          onChange={(e) => onValueChange({ ...value, model: e.target.value })}
        />
      </div>
    );
  }
  return (
    <div className={bare ? "w-full" : undefined}>
      {!quiet && (
        <label className="label" htmlFor={id}>
          {label}
        </label>
      )}
      <ModelPicker
        id={pill ? undefined : id}
        label={label}
        showSummary={!quiet}
        layout={pill ? "inline" : "field"}
        size={size}
        models={onEffortChange ? models : plainModels}
        providers={groups}
        featured={featured}
        value={value.model ? pickerId(value) : ""}
        // A typed id comes back with no provider: it runs on the chosen one.
        onValueChange={(next, model) => {
          onValueChange(model.provider ? modelRefOf(next) : { provider: value.provider, model: next });
          if (!model.effort && effort) onEffortChange?.(null);
        }}
        effort={effort ?? undefined}
        onEffortChange={onEffortChange}
        searchable
        allowCustom
      />
    </div>
  );
}
