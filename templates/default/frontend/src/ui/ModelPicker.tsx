import { Combobox, type ComboboxSize } from "@/components/pui/combobox/combobox";
import { Input } from "@/components/pui/input/input";
import { useMemo } from "react";

/** Searchable pick from a provider's model list (often thousands: pui's Combobox windows
 *  the rows). When the provider listed nothing, a plain field so a model id can still be
 *  typed. A bound model the provider stopped listing stays in the list. */
export function ModelPicker({
  models,
  value,
  onValueChange,
  label,
  hideLabel,
  description,
  size,
  disabled,
}: {
  models: string[];
  value: string;
  onValueChange: (value: string) => void;
  label: string;
  hideLabel?: boolean;
  description?: string;
  size?: ComboboxSize;
  disabled?: boolean;
}) {
  const options = useMemo(
    () => (value && !models.includes(value) ? [value, ...models] : models).map((id) => ({ value: id, label: id })),
    [models, value],
  );
  if (!models.length) {
    return (
      <Input
        label={label}
        hideLabel={hideLabel}
        description={description}
        size={size}
        className="mono"
        value={value}
        disabled={disabled}
        placeholder="model id"
        onChange={(e) => onValueChange(e.target.value)}
      />
    );
  }
  return (
    <Combobox
      label={label}
      hideLabel={hideLabel}
      description={description}
      size={size}
      className="mono"
      options={options}
      value={value}
      onValueChange={(next) => next && onValueChange(next)}
      disabled={disabled}
      placeholder="Search models…"
      emptyMessage="No matching model"
    />
  );
}
