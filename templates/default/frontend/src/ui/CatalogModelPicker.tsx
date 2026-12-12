import { Input } from "pui/input";
import { ModelPicker } from "pui/model-picker";
import { useEffect, useMemo } from "react";
import { useProviderModels } from "../lib/hooks";
import type { Provider } from "../lib/types";
import { bare, pickerModels, pickerProvider } from "./catalogModels";
import { Field } from "./surfaces";

/**
 * A provider's text models in pui's ModelPicker: searchable, each with the name, context and
 * billed prices its catalog has (`/providers/{id}/models`), and any id typed in. The ids show
 * at once and the facts fill in when they load. With no provider, or one that lists no
 * models, a plain field takes an id. A blank model takes the provider's first, the one the
 * picker shows.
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
  const facts = useProviderModels(provider?.id ?? "").data;
  const models = useMemo(
    () => (provider?.models.length ? pickerModels(provider.id, facts ?? provider.models.map(bare)) : []),
    [provider, facts],
  );
  const providers = useMemo(() => (provider ? [pickerProvider(provider)] : []), [provider]);
  const first = models[0]?.id;

  useEffect(() => {
    if (!value && first) onValueChange(first);
  }, [value, first, onValueChange]);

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
    <Field label={label}>
      <ModelPicker
        className="model-field"
        models={models}
        providers={providers}
        value={value || first}
        onValueChange={(id) => onValueChange(id)}
        searchable
        allowCustom
      />
    </Field>
  );
}
