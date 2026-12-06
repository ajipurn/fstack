import type { ReactNode } from "react";
import type { AgentTool, Provider } from "../../lib/types";
import { Checkbox, Chip, Field, Input, ModelPicker, Select, Skeleton } from "../../ui";
import { formProblems, type AgentForm } from "./form";

/**
 * An agent's settings: name, description, provider and model, tools, turns and the model's
 * settings. `children` go after the description (the new agent's instructions).
 */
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
  // A tool the agent has that is no longer registered stays listed, so it can be taken off.
  const gone = form.tools.filter((name) => tools && !tools.some((t) => t.name === name));
  const toggle = (name: string, on: boolean) =>
    onChange({ tools: on ? [...form.tools, name] : form.tools.filter((t) => t !== name) });

  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-4">
      <Field label="Name" error={fields.name} className="col-span-2">
        <Input value={form.name} onChange={(e) => onChange({ name: e.target.value })} placeholder="Receipt reader" />
      </Field>
      <Field label="Description" error={fields.description} className="col-span-2">
        <Input
          value={form.description}
          onChange={(e) => onChange({ description: e.target.value })}
          placeholder="What it is for (optional)"
        />
      </Field>
      {children}
      <Field label="Provider">
        <Select
          value={form.provider_id}
          onChange={(id) => onChange({ provider_id: id, model: "" })}
          options={offered.map((p) => ({
            value: p.id,
            label: p.name,
            description: !p.enabled ? "disabled" : p.models.length ? `${p.models.length} models` : "no models loaded",
          }))}
        />
      </Field>
      <Field
        label="Model"
        hint={provider && !provider.models.length ? "No models loaded: type an id, or load them in Configure → Providers." : undefined}
      >
        <ModelPicker
          aria-label="Model"
          models={provider?.models ?? []}
          value={form.model}
          disabled={!provider}
          onChange={(model) => onChange({ model })}
        />
      </Field>
      <div className="col-span-2 space-y-2">
        <div className="text-xs font-medium text-muted">Tools</div>
        {!tools ? (
          <Skeleton className="h-10" />
        ) : !tools.length && !gone.length ? (
          <p className="text-xs text-muted">No tools are registered (backend/app/services/tools.py).</p>
        ) : (
          <>
            {tools.map((tool) => (
              <Checkbox key={tool.name} checked={form.tools.includes(tool.name)} onChange={(on) => toggle(tool.name, on)}>
                <span className="flex items-center gap-1.5">
                  <span className="mono text-xs">{tool.name}</span>
                  {!tool.read_only && <Chip tone="warn">needs approval</Chip>}
                </span>
                <span className="block text-xs text-muted">{tool.description}</span>
              </Checkbox>
            ))}
            {gone.map((name) => (
              <Checkbox key={name} checked onChange={() => toggle(name, false)}>
                <span className="mono text-xs">{name}</span>
                <span className="block text-xs text-danger-ink">No longer registered: untick it to save.</span>
              </Checkbox>
            ))}
            {tools.some((t) => !t.read_only) && (
              <p className="text-xs text-muted">A tool that needs approval changes something: the run waits for a person to approve each call.</p>
            )}
          </>
        )}
      </div>
      <div className="col-span-2 grid grid-cols-3 gap-x-3 gap-y-4">
        <Field label="Max turns" error={fields.max_turns} hint={fields.max_turns ? undefined : "1–20"}>
          <Input type="number" min={1} max={20} step={1} value={form.max_turns} onChange={(e) => onChange({ max_turns: e.target.value })} />
        </Field>
        <Field label="Temperature" error={fields.temperature}>
          <Input
            type="number"
            min={0}
            max={2}
            step={0.1}
            placeholder="Model default"
            value={form.temperature}
            onChange={(e) => onChange({ temperature: e.target.value })}
          />
        </Field>
        <Field label="Max output tokens" error={fields.max_tokens}>
          <Input
            type="number"
            min={1}
            step={1}
            placeholder="Model default"
            value={form.max_tokens}
            onChange={(e) => onChange({ max_tokens: e.target.value })}
          />
        </Field>
      </div>
    </div>
  );
}
