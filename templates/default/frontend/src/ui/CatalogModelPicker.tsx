import { Input } from "pui/input";
import { ModelPicker } from "pui/model-picker";
import { Select } from "pui/select";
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
}: {
  providers: Provider[];
  value: ModelRef;
  onValueChange: (next: ModelRef) => void;
  label?: string;
  /** The fields' size when no provider lists a model (the picker's pill has one size). */
  size?: "sm" | "md";
  /** The pill alone, for a header or a toolbar: `label` names it but doesn't show, and the
   *  facts under it (context, prices) stay out. */
  pill?: boolean;
}) {
  const id = useId();
  const facts = useProvidersModels(providers.map((p) => p.id));
  const { provider: chosen, model } = value;
  const models = useMemo(() => catalogModels(providers, facts, { provider: chosen, model }), [providers, facts, chosen, model]);
  const groups = useMemo(() => providers.map(pickerProvider), [providers]);
  const featured = useMemo(() => {
    const own = models.filter((m) => m.provider === chosen).slice(0, 4);
    return own.length ? own.map((m) => m.id) : undefined;
  }, [models, chosen]);

  if (!models.length) {
    return (
      <div className={pill ? "flex items-center gap-2" : "space-y-4"}>
        {providers.length > 1 && (
          <Select
            label="Provider"
            hideLabel={pill}
            rootClassName={pill ? "w-36" : undefined}
            size={size}
            value={value.provider}
            onValueChange={(provider) => onValueChange({ provider, model: "" })}
            options={providers.map((p) => ({ value: p.id, label: p.name }))}
          />
        )}
        <Input
          label={label}
          hideLabel={pill}
          rootClassName={pill ? "w-48" : undefined}
          size={size}
          description={providers.length && !pill ? "No models loaded: type an id, or load them in Configure → Providers." : undefined}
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
    // A pill gets room of its own (model-pill, styles/pui.css): pui's ModelPicker is an
    // inline-size container, so a slot that sizes to its content would give it none.
    <div className={pill ? "model-pill" : undefined}>
      {!pill && (
        <label className="label" htmlFor={id}>
          {label}
        </label>
      )}
      <ModelPicker
        id={pill ? undefined : id}
        label={label}
        showSummary={!pill}
        layout="field"
        models={models}
        providers={groups}
        featured={featured}
        value={value.model ? pickerId(value) : ""}
        // A typed id comes back with no provider: it runs on the chosen one.
        onValueChange={(next, model) => onValueChange(model.provider ? modelRefOf(next) : { provider: value.provider, model: next })}
        searchable
        allowCustom
      />
    </div>
  );
}
