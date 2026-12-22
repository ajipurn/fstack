import { Button } from "@/components/pui/button/button";
import { NumberField } from "@/components/pui/number-field/number-field";
import { Switch } from "@/components/pui/switch/switch";
import type { ReactNode } from "react";
import { ArrowRotateLeft } from "../../ui/icons";
import { PARAMETERS, RETRIES, TOOL_NAMES, type ChatSettings } from "./settings";
import type { PlaygroundTool } from "./types";

type Props = {
  saved: ChatSettings;
  update: (patch: Partial<ChatSettings>) => void;
  tools: PlaygroundTool[];
  offer: (name: string, on: boolean) => void;
  /** The model's pill; none while comparing, when each lane picks its own above its chat. */
  model?: ReactNode;
};

/** A row: its name on the left, its control on the right, every control's right edge one line. */
function Row({ label, htmlFor, fill, children }: { label: string; htmlFor?: string; fill?: boolean; children: ReactNode }) {
  return (
    <div className="studio-row">
      <label htmlFor={htmlFor} className="truncate">
        {label}
      </label>
      <div className="studio-control" data-fill={fill || undefined}>
        {children}
      </div>
    </div>
  );
}

/**
 * The top of the Playground's panel: the model, the parameters every request takes, and
 * the tools the model may call.
 */
export function ModelSettings({ saved, update, tools, offer, model }: Props) {
  const enabled = tools.filter((tool) => saved.tools.includes(tool.name)).length;
  const tuned = [...PARAMETERS, RETRIES].some(({ key }) => saved[key] !== "");
  return (
    <>
      <section className="space-y-2">
        <div className="studio-head">
          <h2 className="font-medium">Model</h2>
          {tuned && (
            <Button size="xs" variant="ghost" onClick={() => update({ temperature: "", maxTokens: "", retries: "" })}>
              <ArrowRotateLeft /> Reset
            </Button>
          )}
        </div>
        {model ? (
          <Row label="Model" htmlFor="playground-model">
            {model}
          </Row>
        ) : (
          <p className="text-xs text-muted">Each lane picks its model above its chat.</p>
        )}
        {PARAMETERS.map(({ key, label, ...props }) => (
          <Row key={key} label={label} htmlFor={`playground-${key}`} fill>
            <NumberField
              id={`playground-${key}`}
              label={label}
              hideLabel
              size="sm"
              allowEmpty
              placeholder="Default"
              {...props}
              value={saved[key] === "" ? null : Number(saved[key])}
              onValueChange={(next) => update({ [key]: next === null ? "" : String(next) })}
            />
          </Row>
        ))}
        <Row label={RETRIES.label} htmlFor="playground-retries" fill>
          <NumberField
            id="playground-retries"
            label={RETRIES.label}
            hideLabel
            size="sm"
            min={RETRIES.min}
            max={RETRIES.max}
            step={RETRIES.step}
            value={saved.retries === "" ? RETRIES.fallback : Number(saved.retries)}
            onValueChange={(next) => update({ retries: String(next) })}
          />
        </Row>
      </section>
      {tools.length > 0 && (
        <section className="space-y-2">
          <div className="studio-head">
            <h2 className="font-medium">Tools</h2>
            <span className="text-xs text-muted">{enabled ? `${enabled} enabled` : "None enabled"}</span>
          </div>
          {tools.map((tool) => {
            const title = TOOL_NAMES[tool.name] ?? tool.name;
            return (
              <Row key={tool.name} label={title} htmlFor={`tool-${tool.name}`}>
                <Switch
                  id={`tool-${tool.name}`}
                  size="sm"
                  aria-label={title}
                  checked={saved.tools.includes(tool.name)}
                  onCheckedChange={(on) => offer(tool.name, on)}
                />
              </Row>
            );
          })}
        </section>
      )}
    </>
  );
}
