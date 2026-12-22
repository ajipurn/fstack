import { Checkbox } from "@/components/pui/checkbox/checkbox";
import { Input } from "@/components/pui/input/input";
import { Select } from "@/components/pui/select/select";
import { useMemo, type ReactNode } from "react";
import type { Provider } from "../../lib/types";
import { CatalogModelPicker, Chip, Field, Skeleton } from "../../ui";
import { formProblems, type AgentForm } from "./form";
import type { AgentTool } from "./types";

/** `children` go after the description (the new agent's instructions). */
export function AgentFields({
  form,
  onChange,
  providers,
  tools,
  children,
}: {
  form: AgentForm;
  onChange: (patch: Partial<AgentForm>) => void;
  providers: Provider[];
  tools: AgentTool[] | undefined;
  children?: ReactNode;
}) {
  const { fields } = formProblems(form);
  const offered = providers.filter((p) => p.enabled || p.id === form.provider_id);
  const provider = providers.find((p) => p.id === form.provider_id);
  // The provider has its own field here: the picker lists its models only.
  const listed = useMemo(() => (provider ? [provider] : []), [provider]);
  // A tool the agent has that is no longer registered stays listed, so it can be taken off.
  const gone = form.tools.filter((name) => tools && !tools.some((t) => t.name === name));
  const toggle = (name: string, on: boolean) =>
    onChange({ tools: on ? [...form.tools, name] : form.tools.filter((t) => t !== name) });

  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-4 items-start">
      <div className="col-span-2">
        <Input label="Name" error={fields.name} value={form.name} onChange={(e) => onChange({ name: e.target.value })} placeholder="Receipt reader" />
      </div>
      <div className="col-span-2">
        <Input
          label="Description"
          error={fields.description}
          value={form.description}
          onChange={(e) => onChange({ description: e.target.value })}
          placeholder="What it is for (optional)"
        />
      </div>
      {children}
      <div className="col-span-2">
        <Select
          label="Provider"
          value={form.provider_id}
          onValueChange={(id) => onChange({ provider_id: id, model: "" })}
          options={offered.map((p) => ({
            value: p.id,
            label: p.name,
            description: !p.enabled ? "disabled" : p.models.length ? `${p.models.length} models` : "no models loaded",
          }))}
        />
      </div>
      {/* Full width: the picker's summary (context and prices) needs the room. */}
      <div className="col-span-2">
        <CatalogModelPicker
          providers={listed}
          value={{ provider: form.provider_id, model: form.model }}
          onValueChange={({ model }) => onChange({ model })}
          effort={form.effort}
          onEffortChange={(effort) => onChange({ effort })}
        />
      </div>
      <Field label="Tools" className="col-span-2 space-y-2">
        {!tools ? (
          <Skeleton lines={2} />
        ) : !tools.length && !gone.length ? (
          <p className="text-xs text-muted">No tools are registered (backend/app/services/tools.py).</p>
        ) : (
          <>
            {tools.map((tool) => (
              <Checkbox
                key={tool.name}
                checked={form.tools.includes(tool.name)}
                onCheckedChange={(on) => toggle(tool.name, on)}
                label={
                  <span className="flex items-center gap-1.5">
                    <span className="mono text-xs">{tool.name}</span>
                    {!tool.read_only && <Chip tone="warn">needs approval</Chip>}
                  </span>
                }
                description={tool.description}
              />
            ))}
            {gone.map((name) => (
              <Checkbox
                key={name}
                checked
                onCheckedChange={() => toggle(name, false)}
                label={<span className="mono text-xs">{name}</span>}
                description={<span className="text-danger-ink">No longer registered: untick it to save.</span>}
              />
            ))}
            {tools.some((t) => !t.read_only) && (
              <p className="text-xs text-muted">A tool that needs approval changes something: the run waits for a person to approve each call.</p>
            )}
          </>
        )}
      </Field>
      <div className="col-span-2 grid grid-cols-3 gap-x-3 gap-y-4 items-start">
        <Input
          label="Max turns"
          error={fields.max_turns}
          description={fields.max_turns ? undefined : "1–20"}
          type="number"
          min={1}
          max={20}
          step={1}
          value={form.max_turns}
          onChange={(e) => onChange({ max_turns: e.target.value })}
        />
        <Input
          label="Temperature"
          error={fields.temperature}
          type="number"
          min={0}
          max={2}
          step={0.1}
          placeholder="Model default"
          value={form.temperature}
          onChange={(e) => onChange({ temperature: e.target.value })}
        />
        <Input
          label="Max output tokens"
          error={fields.max_tokens}
          type="number"
          min={1}
          step={1}
          placeholder="Model default"
          value={form.max_tokens}
          onChange={(e) => onChange({ max_tokens: e.target.value })}
        />
      </div>
    </div>
  );
}
