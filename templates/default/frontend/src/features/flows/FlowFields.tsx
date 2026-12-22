import { NumberField } from "@/components/pui/number-field/number-field";
import { Select } from "@/components/pui/select/select";
import { Switch } from "@/components/pui/switch/switch";
import { Textarea } from "@/components/pui/textarea/textarea";
import { useMemo } from "react";
import type { Provider } from "../../lib/types";
import { CatalogModelPicker, type ModelRef } from "../../ui";
import type { InputDraft, InputField } from "./form";

/** A description as a sentence: a schema's often ends without a full stop. */
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** What a field's description says, with "Required." for one the run can't go without. */
const hint = (field: InputField) =>
  [field.description && sentence(field.description), field.required && "Required."].filter(Boolean).join(" ") || undefined;

/** A field of the input, as its kind draws it. */
function InputControl({ field, value, error, onChange }: { field: InputField; value: InputDraft[string]; error?: string; onChange: (value: InputDraft[string]) => void }) {
  switch (field.kind) {
    case "text":
      return (
        <Textarea
          label={field.title}
          description={hint(field)}
          rows={4}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case "number":
      return (
        <NumberField
          label={field.title}
          description={hint(field)}
          allowEmpty
          placeholder={field.required ? undefined : "Default"}
          min={field.min}
          max={field.max}
          step={field.step}
          formatOptions={{ minimumFractionDigits: 0 }}
          value={typeof value === "number" ? value : null}
          onValueChange={onChange}
        />
      );
    case "boolean":
      return <Switch label={field.title} checked={value === true} onCheckedChange={onChange} />;
    case "json":
      return (
        <Textarea
          label={field.title}
          description={error ? undefined : [hint(field), "JSON."].filter(Boolean).join(" ")}
          error={error}
          rows={4}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
        />
      );
  }
}

/** A run's form: a field per property of the flow's input, then the provider (one of
 *  `providers`, the enabled ones) and model it runs on. */
export function FlowFields({
  fields,
  draft,
  problems,
  onDraft,
  providers,
  pick,
  onPick,
}: {
  fields: readonly InputField[];
  draft: InputDraft;
  problems: Record<string, string>;
  onDraft: (patch: InputDraft) => void;
  providers: Provider[];
  pick: ModelRef;
  onPick: (pick: ModelRef) => void;
}) {
  const provider = providers.find((p) => p.id === pick.provider);
  // The provider has its own field here: the picker lists its models only.
  const listed = useMemo(() => (provider ? [provider] : []), [provider]);
  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-4 items-start">
      {fields.map((field) => (
        <div key={field.name} className="col-span-2">
          <InputControl field={field} value={draft[field.name]} error={problems[field.name]} onChange={(value) => onDraft({ [field.name]: value })} />
        </div>
      ))}
      <div className="col-span-2">
        <Select
          label="Provider"
          value={pick.provider}
          onValueChange={(id) => onPick({ provider: id, model: "" })}
          options={providers.map((p) => ({ value: p.id, label: p.name, description: p.models.length ? `${p.models.length} models` : "no models loaded" }))}
        />
      </div>
      <div className="col-span-2">
        <CatalogModelPicker providers={listed} value={pick} onValueChange={({ model }) => onPick({ provider: pick.provider, model })} />
      </div>
    </div>
  );
}
