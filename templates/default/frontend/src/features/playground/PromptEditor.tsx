import { IconMaximize, IconPlus } from "@tabler/icons-react";
import { Button, IconButton } from "@/components/pui/button/button";
import { Dialog, DialogContent } from "@/components/pui/dialog/dialog";
import { Input } from "@/components/pui/input/input";
import { SegmentedControl } from "@/components/pui/segmented-control/segmented-control";
import { Textarea } from "@/components/pui/textarea/textarea";
import { Tooltip } from "@/components/pui/tooltip/tooltip";
import { useState } from "react";
import { glyph, TrashBin } from "../../ui/icons";
import { VARIABLE, type ChatSettings, type PromptMessage } from "./settings";

const Maximize = glyph(IconMaximize);
const Plus = glyph(IconPlus);

const ROLES = [
  { value: "user", label: "User" },
  { value: "assistant", label: "Assistant" },
] as const satisfies readonly { value: PromptMessage["role"]; label: string }[];

let serial = 0;
const exampleId = () => `example-${Date.now().toString(36)}${(serial++).toString(36)}`;

type Props = {
  saved: ChatSettings;
  update: (patch: Partial<ChatSettings>) => void;
  /** The {{names}} the system message, the examples and the user's messages use. */
  variables: string[];
};

/** A part of the prompt: its name, and what it does at a glance. */
function Part({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="studio-head">
        <h2 className="font-medium">{title}</h2>
        {hint && <span className="truncate text-xs text-muted">{hint}</span>}
      </div>
      {children}
    </section>
  );
}

/**
 * The Playground's prompt, as one document under its model: the system message, the
 * example turns sent before the conversation, and the {{variables}}' values.
 */
export function PromptEditor({ saved, update, variables }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const names = [...variables, ...saved.declared.filter((name) => !variables.includes(name))];
  const changeSystem = (system: string) => {
    if (system !== saved.system) update({ system, version: null });
  };
  const setExample = (id: string, patch: Partial<PromptMessage>) =>
    update({ examples: saved.examples.map((m) => (m.id === id ? { ...m, ...patch } : m)) });
  const addExample = () => {
    const last = saved.examples.at(-1);
    update({ examples: [...saved.examples, { id: exampleId(), role: last?.role === "user" ? "assistant" : "user", content: "" }] });
  };

  return (
    <>
      <Part title="System message" hint={saved.version ? `From ${saved.version.key} v${saved.version.version}` : undefined}>
        <div className="relative">
          <Textarea
            id="playground-system"
            label="System message"
            hideLabel
            size="sm"
            rows={10}
            className="pr-8"
            description={saved.version ? "Editing detaches it from that prompt version." : undefined}
            placeholder="Describe the model’s role, tone and response format."
            value={saved.system}
            onChange={(e) => changeSystem(e.target.value)}
          />
          <span className="absolute top-1 right-1">
            <Tooltip content="Expand editor">
              <IconButton size="xs" variant="ghost" aria-label="Expand system message" onClick={() => setDraft(saved.system)}>
                <Maximize />
              </IconButton>
            </Tooltip>
          </span>
        </div>
      </Part>

      <Part title="Examples" hint={saved.examples.length ? "Sent before the conversation" : undefined}>
        {saved.examples.map((message, i) => (
          <div key={message.id} className="studio-example">
            <div className="flex items-center justify-between gap-2">
              <SegmentedControl
                label={`Example ${i + 1} is from`}
                size="xs"
                options={ROLES}
                value={message.role}
                onValueChange={(role) => setExample(message.id, { role })}
              />
              <Tooltip content="Remove">
                <IconButton
                  size="xs"
                  variant="ghost-danger"
                  aria-label={`Delete example ${i + 1}`}
                  onClick={() => update({ examples: saved.examples.filter((m) => m.id !== message.id) })}
                >
                  <TrashBin />
                </IconButton>
              </Tooltip>
            </div>
            <Textarea
              label={`Example ${i + 1}`}
              hideLabel
              size="sm"
              rows={2}
              placeholder={message.role === "user" ? "What the user asks" : "How the model answers"}
              value={message.content}
              onChange={(e) => setExample(message.id, { content: e.target.value })}
            />
          </div>
        ))}
        <Button size="xs" variant="ghost" onClick={addExample}>
          <Plus /> Add message
        </Button>
      </Part>

      <Part title="Variables" hint={names.length ? undefined : "Write {{name}} in a message, or add one"}>
        <Variables saved={saved} update={update} names={names} used={variables} />
      </Part>
      <Dialog open={draft !== null} onOpenChange={(next) => !next && setDraft(null)}>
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
    </>
  );
}

/** Each {{name}}'s value: the ones the messages use, and the ones added by name, which can go. */
function Variables({
  saved,
  update,
  names,
  used,
}: {
  saved: ChatSettings;
  update: (patch: Partial<ChatSettings>) => void;
  names: string[];
  used: string[];
}) {
  const [adding, setAdding] = useState("");
  const name = adding.trim();
  const problem = !name ? "" : !VARIABLE.test(name) ? "Lowercase letters, digits and _, starting with a letter." : names.includes(name) ? "It's there already." : "";
  const add = () => {
    if (!name || problem) return;
    update({ declared: [...saved.declared, name] });
    setAdding("");
  };
  return (
    <div className="space-y-2">
      {names.map((variable) => (
        <div key={variable} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] items-center gap-2">
          <label htmlFor={`variable-${variable}`} className="mono truncate text-xs text-ink-2">{`{{${variable}}}`}</label>
          <Input
            id={`variable-${variable}`}
            label={variable}
            hideLabel
            size="sm"
            placeholder="Value"
            value={saved.variables[variable] ?? ""}
            onChange={(e) => update({ variables: { ...saved.variables, [variable]: e.target.value } })}
          />
          {used.includes(variable) ? (
            <span className="w-6" />
          ) : (
            <Tooltip content="Remove">
              <IconButton
                size="xs"
                variant="ghost-danger"
                aria-label={`Delete variable ${variable}`}
                onClick={() => update({ declared: saved.declared.filter((v) => v !== variable) })}
              >
                <TrashBin />
              </IconButton>
            </Tooltip>
          )}
        </div>
      ))}
      <div className="flex items-start gap-2">
        <Input
          rootClassName="min-w-0 flex-1"
          size="sm"
          label="New variable"
          hideLabel
          className="mono"
          placeholder="name"
          value={adding}
          error={problem || undefined}
          onChange={(e) => setAdding(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
        />
        <Button size="sm" variant="secondary" disabled={!name || !!problem} onClick={add}>
          <Plus /> Add
        </Button>
      </div>
    </div>
  );
}
