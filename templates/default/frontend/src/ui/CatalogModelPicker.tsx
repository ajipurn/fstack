import { Input } from "pui/input";
import { ModelPicker } from "pui/model-picker";
import { useId, useMemo } from "react";
import { useProviderModels } from "../lib/hooks";
import type { Provider } from "../lib/types";
import { bare, pickerModels, pickerProvider } from "./catalogModels";

/**
 * A provider's text models in pui's ModelPicker as a form field: searchable, each with the
 * name, context and billed prices its catalog has (`/providers/{id}/models`), and any id typed
 * in. The ids show at once and the facts fill in when they load; a blank model reads "Choose
 * a model". With no provider, or one that lists no models, a plain field takes an id.
 */
export function CatalogModelPicker({
  provider,
  value,
  onValueChange,
  label = "Model",
}: {
  provider: Provider | undefined;
  value: string;
  onValueChange: (model: string) => void;
  label?: string;
}) {
  const id = useId();
  const facts = useProviderModels(provider?.id ?? "").data;
  const models = useMemo(
    () => (provider?.models.length ? pickerModels(provider.id, facts ?? provider.models.map(bare)) : []),
    [provider, facts],
  );
  const providers = useMemo(() => (provider ? [pickerProvider(provider)] : []), [provider]);

  if (!provider || !models.length) {
    return (
      <Input
        label={label}
        description={provider ? "No models loaded: type an id, or load them in Configure → Providers." : undefined}
        className="mono"
        value={value}
        disabled={!provider}
        placeholder="model id"
        onChange={(e) => onValueChange(e.target.value)}
      />
    );
  }
  return (
    <div>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <ModelPicker
        id={id}
        layout="field"
        models={models}
        providers={providers}
        value={value}
        onValueChange={(next) => onValueChange(next)}
        searchable
        allowCustom
      />
    </div>
  );
}
