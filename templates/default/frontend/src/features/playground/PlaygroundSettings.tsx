import { IconAdjustmentsHorizontal, IconClock, IconMaximize, IconVariable } from "@tabler/icons-react";
import { Disclosure } from "pui/accordion";
import { Button, IconButton } from "pui/button";
import { Dialog, DialogContent } from "pui/dialog";
import { Input } from "pui/input";
import { Switch } from "pui/switch";
import { Textarea } from "pui/textarea";
import { Tooltip } from "pui/tooltip";
import { useState } from "react";
import { Chip, Morph, Panel, ScrollArea } from "../../ui";
import { ArrowRotateLeft, ChartColumn, FileText, glyph, Wrench } from "../../ui/icons";
import type { PlaygroundTool } from "./types";

const Adjustments = glyph(IconAdjustmentsHorizontal);
const Clock = glyph(IconClock);
const Maximize = glyph(IconMaximize);
const Variable = glyph(IconVariable);

export type ChatSettings = {
  system: string;
  /** The prompt version the system message came from, until it is edited. */
  version: { id: string; key: string; version: number } | null;
  tools: string[];
  variables: Record<string, string>;
  temperature: string;
  maxTokens: string;
  retries: string;
};

const PARAMETERS = [
  { key: "temperature", label: "Temperature", min: 0, max: 2, step: 0.1, placeholder: "Default" },
  { key: "maxTokens", label: "Max output tokens", min: 1, max: undefined, step: 1, placeholder: "Default" },
  { key: "retries", label: "Retries", min: 0, max: 5, step: 1, placeholder: "2" },
] as const;

function toolDetails(tool: PlaygroundTool) {
  switch (tool.name) {
    case "current_time":
      return { Icon: Clock, title: "Current time", hint: "Date and time in the workspace’s time zone." };
    case "usage_summary":
      return { Icon: ChartColumn, title: "Usage summary", hint: "Model requests, tokens and spend in USD." };
    default:
      return { Icon: Wrench, title: tool.name, hint: tool.description };
  }
}

type Props = {
  saved: ChatSettings;
  update: (patch: Partial<ChatSettings>) => void;
  variables: string[];
  tools: PlaygroundTool[];
  offer: (name: string, on: boolean) => void;
};

export function PlaygroundSettings({ saved, update, variables, tools, offer }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const enabled = tools.filter((tool) => saved.tools.includes(tool.name)).length;
  const tuned = PARAMETERS.some(({ key }) => saved[key] !== "");
  const changeSystem = (system: string) => {
    if (system !== saved.system) update({ system, version: null });
  };

  return (
    <Panel bodyClassName="flex min-h-0 flex-col" title="Settings">
      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-4 p-4">
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <label htmlFor="playground-system" className="flex items-center gap-2 font-medium">
                <FileText className="text-muted" /> System message
              </label>
              <Tooltip content="Expand editor">
                <IconButton size="xs" variant="ghost" aria-label="Expand system message" onClick={() => setDraft(saved.system)}>
                  <Maximize />
                </IconButton>
              </Tooltip>
            </div>
            <Textarea
              id="playground-system"
              aria-label="System message"
              label="System message"
              hideLabel
              size="sm"
              rows={5}
              description={
                saved.version ? `From ${saved.version.key} v${saved.version.version}. Editing detaches this prompt version.` : undefined
              }
              placeholder="Describe the model’s role, tone and response format."
              value={saved.system}
              onChange={(e) => changeSystem(e.target.value)}
            />
          </section>
          {variables.length > 0 && (
            <section className="space-y-3 border-t border-line pt-4">
              <h3 className="flex items-center gap-2 font-medium">
                <Variable className="text-muted" /> Variables
              </h3>
              {variables.map((name) => (
                <Input
                  key={name}
                  size="sm"
                  label={<span className="mono">{`{{${name}}}`}</span>}
                  value={saved.variables[name] ?? ""}
                  onChange={(e) => update({ variables: { ...saved.variables, [name]: e.target.value } })}
                />
              ))}
            </section>
          )}
          {tools.length > 0 && (
            <section aria-labelledby="playground-tools" className="space-y-4 border-t border-line pt-4">
              <div className="flex items-center justify-between">
                <h3 id="playground-tools" className="flex items-center gap-2 font-medium">
                  <Wrench className="text-muted" /> Tools
                </h3>
                <Chip tone={enabled ? "accent" : "neutral"}>
                  <Morph>{enabled}</Morph> enabled
                </Chip>
              </div>
              {tools.map((tool) => {
                const { Icon, title, hint } = toolDetails(tool);
                return (
                  <div key={tool.name} className="flex items-start gap-2.5">
                    <span className="grid size-8 shrink-0 place-items-center rounded-(--control-r-sm) bg-surface-2 text-ink-2">
                      <Icon />
                    </span>
                    <label htmlFor={`tool-${tool.name}`} className="min-w-0 flex-1 cursor-pointer wrap-anywhere">
                      <span className="block font-medium">{title}</span>
                      <span className="mt-0.5 block text-xs text-muted">{hint}</span>
                    </label>
                    <Switch
                      id={`tool-${tool.name}`}
                      size="sm"
                      aria-label={title}
                      checked={saved.tools.includes(tool.name)}
                      onCheckedChange={(on) => offer(tool.name, on)}
                    />
                  </div>
                );
              })}
            </section>
          )}
          <Disclosure
            defaultOpen
            title={
              <span className="flex items-center gap-2">
                <Adjustments className="text-muted" /> Advanced {tuned && <Chip tone="accent">Custom</Chip>}
              </span>
            }
          >
            <div className="space-y-3 px-1 pt-1">
              {PARAMETERS.map(({ key, label, ...props }) => (
                <div className="grid grid-cols-[1fr_40%] items-center gap-2" key={key}>
                  <label className="text-ink-2" htmlFor={`playground-${key}`}>
                    {label}
                  </label>
                  <Input
                    id={`playground-${key}`}
                    aria-label={label}
                    label={label}
                    hideLabel
                    size="sm"
                    type="number"
                    {...props}
                    value={saved[key]}
                    onChange={(e) => update({ [key]: e.target.value })}
                  />
                </div>
              ))}
              {tuned && (
                <Button size="xs" variant="ghost" onClick={() => update({ temperature: "", maxTokens: "", retries: "" })}>
                  <ArrowRotateLeft /> Reset parameters
                </Button>
              )}
            </div>
          </Disclosure>
        </div>
      </ScrollArea>
      <Dialog open={draft !== null} onOpenChange={(open) => !open && setDraft(null)}>
        <DialogContent
          title="System message"
          width="40rem"
          footer={
            <>
              <Button size="sm" variant="secondary" onClick={() => setDraft(null)}>
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  if (draft !== null) changeSystem(draft);
                  setDraft(null);
                }}
              >
                Apply
              </Button>
            </>
          }
        >
          <div className="pt-1">
            <Textarea label="System message" hideLabel size="sm" rows={14} value={draft ?? ""} onChange={(e) => setDraft(e.target.value)} />
          </div>
        </DialogContent>
      </Dialog>
    </Panel>
  );
}
