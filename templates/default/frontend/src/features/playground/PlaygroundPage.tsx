import { ChevronDown, FileText, FloppyDisk, Wrench } from "@gravity-ui/icons";
import { Disclosure } from "pui/accordion";
import { AiChat, type AiChatMessage, type ChatModel, type ChatRespond, type ChatSuggestion, type ChatTool } from "pui/ai-chat";
import { Button, ButtonLink } from "pui/button";
import { Dialog, DialogContent } from "pui/dialog";
import { DropdownMenu } from "pui/dropdown-menu";
import { GenerationStats } from "pui/generation-stats";
import { Input } from "pui/input";
import type { Effort } from "pui/model-picker";
import { Switch } from "pui/switch";
import { Textarea } from "pui/textarea";
import { createElement, isValidElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { errorMessage } from "../../lib/api";
import { tokens, usd } from "../../lib/format";
import { useChatAttach, useCreatePrompt, usePrompt, usePrompts, useProviders, useProvidersModels } from "../../lib/hooks";
import { CatalogModelPicker, Chip, Empty, Field, Morph, PageHeader, PageSkeleton, Panel, ScrollArea } from "../../ui";
import { catalogModels, modelRefOf, providerMark } from "../../ui/catalogModels";
import { playgroundStream, usePlaygroundTools } from "./hooks";
import { replyStats, type ReplyStats } from "./stats";
import type { PlaygroundChat, StreamedTool } from "./types";

const ACCEPT = "image/png,image/jpeg,image/gif,image/webp";
const PLACEHOLDER = /\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g;
const NO_PROMPT = "__none";
const SAVED_KEY = "playground.v2";
/** Before the chat was pui's AiChat: its settings carry over, its conversation doesn't. */
const OLD_KEY = "playground.v1";

/** What an empty conversation offers to start with. One that needs a tool turns it on, and
 *  shows only while that read-only tool is registered (`services/tools.py`). */
const STARTERS: { text: string; tool?: string }[] = [
  { text: "What's the date and time right now?", tool: "current_time" },
  { text: "How much did I spend on models over the last 7 days?", tool: "usage_summary" },
  { text: "Explain what a system message does, in two sentences." },
];

type Saved = {
  provider: string;
  model: string;
  /** The model's reasoning effort; null = its own (not sent). */
  effort: Effort | null;
  system: string;
  /** The prompt version the system message came from, until it is edited. */
  version: { id: string; key: string; version: number } | null;
  /** The loaded prompt's user message, offered to send while the chat is empty. */
  template: string;
  tools: string[];
  variables: Record<string, string>;
  temperature: string;
  maxTokens: string;
  retries: string;
  /** The chat as AiChat last settled it, without React nodes. */
  messages: AiChatMessage[];
  /** Each reply's measured stats, by its id (`respond`'s `replyId`). */
  stats: Record<string, ReplyStats>;
};

const EMPTY: Saved = {
  provider: "",
  model: "",
  effort: null,
  system: "",
  version: null,
  template: "",
  tools: [],
  variables: {},
  temperature: "",
  maxTokens: "",
  retries: "",
  messages: [],
  stats: {},
};

function readSaved(): Saved {
  try {
    const saved = JSON.parse(localStorage.getItem(SAVED_KEY) ?? "null");
    if (saved && typeof saved === "object") return { ...EMPTY, ...saved };
    const old = JSON.parse(localStorage.getItem(OLD_KEY) ?? "null");
    if (old && typeof old === "object") return { ...EMPTY, ...old, messages: [], stats: {} };
  } catch {
    // private window or blocked storage: start empty
  }
  return EMPTY;
}

/** Tool icons are React nodes, which JSON can't hold: a reloaded chip shows the default icon. */
const plain = (messages: AiChatMessage[]): AiChatMessage[] =>
  JSON.parse(JSON.stringify(messages, (_, value: unknown) => (isValidElement(value) ? undefined : value)));

function variablesIn(...texts: string[]): string[] {
  const seen = new Set<string>();
  for (const text of texts) for (const match of text.matchAll(PLACEHOLDER)) seen.add(match[1]);
  return [...seen];
}

/** A tool the model called during a turn, as AiChat's chip: its arguments and its answer. */
/** A tool the model called during a turn, as AiChat's chip: running, then its answer. */
function toolChip(tool: StreamedTool): ChatTool {
  return {
    id: tool.id || tool.name,
    label: `Running ${tool.name}`,
    doneLabel: tool.status === "error" ? `${tool.name} failed` : `Ran ${tool.name}`,
    status: tool.status,
    input: JSON.stringify(tool.arguments, null, 2),
    output: tool.output,
  };
}

/**
 * Talk to any provider's model in pui's AiChat: a system message, the conversation, images,
 * read-only tools and the model's settings. The conversation stays in this browser; every
 * request is in Usage, under the prompt version the system message came from or `:playground`.
 */
export function PlaygroundPage() {
  const [params, setParams] = useSearchParams();
  const providers = useProviders();
  const prompts = usePrompts();
  const tools = usePlaygroundTools();
  const upload = useChatAttach();
  const [saved, setSaved] = useState<Saved>(readSaved);
  const [saving, setSaving] = useState(false);

  const update = (patch: Partial<Saved>) => setSaved((s) => ({ ...s, ...patch }));
  const enabled = useMemo(() => (providers.data ?? []).filter((p) => p.enabled), [providers.data]);
  const provider = enabled.find((p) => p.id === saved.provider) ?? enabled[0];
  const model = provider && provider.id === saved.provider ? saved.model : "";
  const published = (prompts.data ?? []).filter((p) => p.active_version_id);
  // The models their catalog says reason. A reasoning model's reply says "Thinking", then
  // "Thought for Ns" beside its mark (AiChat's `models`); a reply of any other model has no
  // head, so no mark stands alone above its answer.
  const facts = useProvidersModels(enabled.map((p) => p.id));
  const reasoning = useMemo(() => new Set(facts.flatMap((list) => (list ?? []).filter((m) => m.reasoning).map((m) => m.id))), [facts]);
  const chatModels = useMemo<ChatModel[]>(() => {
    const seen = new Set<string>();
    return catalogModels(enabled, facts, { provider: provider?.id ?? "", model }).flatMap((m) => {
      const id = modelRefOf(m.id).model;
      const owner = enabled.find((p) => p.id === m.provider);
      if (seen.has(id) || !owner || !reasoning.has(id)) return [];
      seen.add(id);
      return [{ id, name: m.name, note: owner.name, mark: createElement(m.mark ?? providerMark(owner)) }];
    });
  }, [enabled, facts, reasoning, provider, model]);
  const readOnly = (tools.data ?? []).filter((t) => t.read_only);
  const variables = useMemo(
    () => variablesIn(saved.system, saved.template, ...saved.messages.filter((m) => m.role === "user").map((m) => m.content)),
    [saved.system, saved.template, saved.messages],
  );
  const tuned = saved.temperature !== "" || saved.maxTokens !== "" || saved.retries !== "";
  const replies = saved.messages.flatMap((m) => (saved.stats[m.id] ? [saved.stats[m.id]] : []));
  const used = replies.reduce((sum, r) => sum + r.usage.total_tokens, 0);
  const spent = replies.reduce<number | null>((sum, r) => (sum === null || r.cost_usd === null ? null : sum + r.cost_usd), 0);
  const offer = (name: string, on: boolean) =>
    setSaved((s) => ({ ...s, tools: on ? [...s.tools.filter((t) => t !== name), name] : s.tools.filter((t) => t !== name) }));

  // A prompt to start from: ?prompt=<key> (Prompts → Open in Playground) loads its active version.
  const asked = params.get("prompt") ?? "";
  const loading = usePrompt(asked);
  useEffect(() => {
    const detail = loading.data;
    const active = detail?.versions.find((v) => v.id === detail.active_version_id);
    if (!detail || !active) return;
    setSaved((s) => ({
      ...s,
      system: active.system,
      template: active.user_template,
      version: { id: active.id, key: detail.key, version: active.version },
    }));
    setParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per loaded prompt
  }, [loading.data]);

  useEffect(() => {
    try {
      localStorage.setItem(SAVED_KEY, JSON.stringify(saved));
    } catch {
      // not worth surfacing
    }
  }, [saved]);

  function body(messages: AiChatMessage[]): PlaygroundChat | null {
    if (!provider || !model) return null;
    return {
      provider_id: provider.id,
      model,
      system: saved.system,
      // A reply that failed has nothing to send back; the rest go as they were said.
      messages: messages
        .filter((m) => m.role === "user" || (m.status !== "error" && m.content))
        .map(({ role, content, attachments }) => {
          const ids = (attachments ?? []).flatMap((a) => (a.id ? [a.id] : []));
          return { role, content, ...(ids.length ? { attachments: ids } : {}) };
        }),
      variables: Object.fromEntries(variables.map((v) => [v, saved.variables[v] ?? ""])),
      ...(saved.version ? { prompt_version_id: saved.version.id } : {}),
      tools: saved.tools.filter((name) => readOnly.some((t) => t.name === name)),
      ...(saved.temperature !== "" ? { temperature: Number(saved.temperature) } : {}),
      ...(saved.maxTokens !== "" ? { max_tokens: Number(saved.maxTokens) } : {}),
      ...(saved.effort ? { reasoning_effort: saved.effort } : {}),
      ...(saved.retries !== "" ? { retries: Number(saved.retries) } : {}),
    };
  }
  // AiChat keeps the `respond` it was given; it reads the settings as they are when it sends.
  const request = useRef(body);
  const reasons = useRef(reasoning);
  useEffect(() => {
    request.current = body;
    reasons.current = reasoning;
  });

  const respond = useCallback<ChatRespond>(async function* (messages, { signal, replyId }) {
    const sent = request.current(messages);
    if (!sent) {
      yield { type: "error", message: "Choose a model first." };
      return;
    }
    // Until the first piece arrives, the reply says who it waits for.
    yield { type: "status", text: `Waiting for ${sent.model}${sent.tools.length ? ", which may call its tools" : ""}` };
    const started = performance.now();
    // A reasoning model thinks before it answers, whether or not its provider sends the text.
    const reasoned = reasons.current.has(sent.model);
    let firstToken: number | undefined;
    let thinking = false;
    try {
      for await (const event of playgroundStream(sent, signal)) {
        if (event.type === "reasoning") {
          if (!thinking) yield { type: "status", text: null };
          thinking = true;
          yield { type: "reasoning", delta: event.delta };
        } else if (event.type === "text") {
          if (firstToken === undefined) {
            firstToken = performance.now() - started;
            // The model has stopped thinking: its line now says for how long.
            if (thinking || reasoned) yield { type: "reasoning-end" };
            yield { type: "status", text: null };
          }
          yield { type: "text", delta: event.delta };
        } else if (event.type === "tool") {
          yield { type: "tool", tool: toolChip(event.tool) };
        } else if (event.type === "done") {
          const { reply } = event;
          const stats: ReplyStats = {
            latency_ms: reply.latency_ms,
            usage: reply.usage,
            cost_usd: reply.cost_usd,
            model: reply.model,
            rates: reply.rates,
            first_token_ms: firstToken === undefined ? undefined : Math.round(firstToken),
          };
          setSaved((s) => ({ ...s, stats: { ...s.stats, [replyId]: stats } }));
        } else {
          yield { type: "error", message: event.message };
          return;
        }
      }
    } catch (error) {
      if (signal.aborted) throw error;
      yield { type: "error", message: errorMessage(error) };
    }
  }, []);

  // Stats go with the replies that are still in the chat.
  const settle = useCallback((messages: AiChatMessage[]) => {
    setSaved((s) => ({
      ...s,
      messages: plain(messages),
      stats: Object.fromEntries(messages.flatMap((m) => (s.stats[m.id] ? [[m.id, s.stats[m.id]]] : []))),
    }));
  }, []);

  const starters: ChatSuggestion[] = STARTERS.filter((s) => !s.tool || readOnly.some((t) => t.name === s.tool)).map(({ text, tool }) => ({
    label: text,
    icon: tool ? createElement(Wrench) : undefined,
    onSelect: tool ? () => offer(tool, true) : undefined,
  }));
  // A loaded prompt's user message comes first: its {{variables}} are in Settings.
  const suggestions: ChatSuggestion[] = saved.template.trim()
    ? [{ label: "Send the prompt's user message", prompt: saved.template, icon: createElement(FileText) }, ...starters.slice(0, 2)]
    : starters;

  if (providers.isPending) return <PageSkeleton />;
  if (!enabled.length) {
    return (
      <Empty
        title="No providers yet"
        action={
          <ButtonLink size="sm" href="/configure/providers" variant="secondary">
            Add a provider
          </ButtonLink>
        }
      >
        Connect OpenAI, Anthropic, Bedrock, Gemini, Workers AI or any OpenAI-compatible endpoint first.
      </Empty>
    );
  }

  return (
    <>
      <PageHeader
        title="Playground"
        description="Try a system message, a model and its settings in a conversation, with images and read-only tools. Every request lands in Usage."
        actions={
          <>
            {replies.length > 0 && (
              <span className="hidden text-xs text-muted tabular-nums sm:inline">
                <Morph>{`${replies.length} ${replies.length === 1 ? "turn" : "turns"} · ${tokens(used)} tok · ${spent === null ? "unpriced" : usd(spent, { precise: true })}`}</Morph>
              </span>
            )}
            <DropdownMenu
              disabled={!published.length}
              trigger={
                <Button size="sm" variant="secondary">
                  <FileText /> Load prompt <ChevronDown />
                </Button>
              }
              items={[
                {
                  type: "radio",
                  value: saved.version?.key ?? NO_PROMPT,
                  onValueChange: (key) => (key === NO_PROMPT ? update({ version: null, template: "" }) : setParams({ prompt: key })),
                  options: [
                    { value: NO_PROMPT, label: "None", description: "Requests are recorded under :playground" },
                    ...published.map((p) => ({ value: p.key, label: p.name, description: `${p.key} · v${p.active_version}` })),
                  ],
                },
              ]}
            />
            <Button size="sm" variant="secondary" onClick={() => setSaving(true)} disabled={!saved.system && !saved.messages.length && !saved.template}>
              <FloppyDisk /> Save as prompt
            </Button>
          </>
        }
      />
      <div className="workbench">
        <AiChat
          fill
          initialMessages={saved.messages}
          respond={respond}
          models={chatModels}
          model={model || undefined}
          modelPicker={
            <CatalogModelPicker
              pill
              size="sm"
              providers={enabled}
              value={{ provider: provider?.id ?? "", model }}
              onValueChange={(next) => update(next)}
              effort={saved.effort}
              onEffortChange={(effort) => update({ effort })}
            />
          }
          greeting="What should we try?"
          placeholder="Write a message… drop or paste images to attach them."
          suggestions={suggestions}
          onAttach={upload}
          accept={ACCEPT}
          onMessagesChange={settle}
          renderMeta={(message) => saved.stats[message.id] && <GenerationStats variant="inline" {...replyStats(saved.stats[message.id])} />}
        />

        <Panel bodyClassName="flex min-h-0 flex-col" title="Settings">
          <ScrollArea className="min-h-0 flex-1">
            <div className="space-y-4 p-4">
              <Textarea
                label="System message"
                size="sm"
                rows={6}
                description={saved.version ? `From ${saved.version.key} v${saved.version.version}: requests are recorded under it until you edit it.` : undefined}
                placeholder="How the model should behave: tone, tools, answer format."
                value={saved.system}
                onChange={(e) => update({ system: e.target.value, version: null })}
              />
              {variables.map((name) => (
                <Input
                  key={name}
                  size="sm"
                  label={<span className="mono">{`{{${name}}}`}</span>}
                  value={saved.variables[name] ?? ""}
                  onChange={(e) => update({ variables: { ...saved.variables, [name]: e.target.value } })}
                />
              ))}
              {readOnly.length > 0 && (
                <Field label="Tools">
                  <div className="divide-y divide-line">
                    {readOnly.map((tool) => (
                      <div key={tool.name} className="flex items-start justify-between gap-3 py-2 first:pt-0 last:pb-0">
                        <label htmlFor={`tool-${tool.name}`} className="min-w-0 cursor-pointer">
                          <span className="mono block text-xs text-ink">{tool.name}</span>
                          <span className="block text-xs text-muted">{tool.description}</span>
                        </label>
                        <Switch
                          id={`tool-${tool.name}`}
                          size="sm"
                          checked={saved.tools.includes(tool.name)}
                          onCheckedChange={(on) => offer(tool.name, on)}
                        />
                      </div>
                    ))}
                  </div>
                </Field>
              )}
              <Disclosure title={<>Advanced{tuned && <Chip tone="accent" className="ml-1">custom</Chip>}</>}>
                <div className="grid grid-cols-2 gap-x-3 gap-y-4 items-start">
                  <Input
                    label="Temperature"
                    size="sm"
                    type="number"
                    min={0}
                    max={2}
                    step={0.1}
                    placeholder="Model default"
                    value={saved.temperature}
                    onChange={(e) => update({ temperature: e.target.value })}
                  />
                  <Input
                    label="Max output tokens"
                    size="sm"
                    type="number"
                    min={1}
                    step={1}
                    placeholder="Model default"
                    value={saved.maxTokens}
                    onChange={(e) => update({ maxTokens: e.target.value })}
                  />
                  <Input
                    label="Retries"
                    size="sm"
                    description="Rate limits, overload, unreachable"
                    type="number"
                    min={0}
                    max={5}
                    step={1}
                    placeholder="2"
                    value={saved.retries}
                    onChange={(e) => update({ retries: e.target.value })}
                  />
                </div>
              </Disclosure>
            </div>
          </ScrollArea>
        </Panel>
      </div>
      <SaveAsPrompt
        open={saving}
        onOpenChange={setSaving}
        system={saved.system}
        userTemplate={saved.messages.find((m) => m.role === "user" && m.content.trim())?.content ?? saved.template}
      />
    </>
  );
}

function SaveAsPrompt({
  open,
  onOpenChange,
  system,
  userTemplate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  system: string;
  userTemplate: string;
}) {
  const [key, setKey] = useState("");
  const [name, setName] = useState("");
  const create = useCreatePrompt();
  const navigate = useNavigate();
  const valid = /^[a-z][a-z0-9_-]{0,79}$/.test(key) && name.trim() !== "" && userTemplate.trim() !== "";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Save as prompt"
        description="A new prompt with this system message, and the first user message as its template. Publish it in Prompts to run it from code."
        width="32rem"
        footer={
          <>
            <Button size="sm" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button size="sm"
              variant="primary"
              disabled={!valid}
              loading={create.isPending}
              onClick={() =>
                create.mutate(
                  { key, name, description: "", system, user_template: userTemplate },
                  { onSuccess: (prompt) => navigate(`/prompts/${prompt.key}`) },
                )
              }
            >
              Save
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Input
            label="Key"
            description="Lowercase letters, digits, - and _: what code runs it by."
            className="mono"
            value={key}
            onChange={(e) => setKey(e.target.value.toLowerCase())}
            placeholder="summarize"
          />
          <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Summarize" />
          {!userTemplate.trim() && <p className="text-xs text-warn-ink">Write a user message first: it becomes the prompt's template.</p>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
