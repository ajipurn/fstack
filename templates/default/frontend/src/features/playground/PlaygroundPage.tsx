import { IconLayoutColumns } from "@tabler/icons-react";
import { ChevronDown, FileText, FloppyDisk, glyph, Wrench } from "../../ui/icons";
import {
  AiChat,
  ChatComposer,
  type AiChatHandle,
  type AiChatMessage,
  type ChatModel,
  type ChatRespond,
  type ChatSuggestion,
  type ChatTool,
} from "@/components/pui/blocks/ai-chat/ai-chat";
import { Button, ButtonLink } from "@/components/pui/button/button";
import { Dialog, DialogContent } from "@/components/pui/dialog/dialog";
import { DropdownMenu } from "@/components/pui/dropdown-menu/dropdown-menu";
import { GenerationStats } from "@/components/pui/generation-stats/generation-stats";
import { Input } from "@/components/pui/input/input";
import type { Effort } from "@/components/pui/blocks/model-picker/model-picker";
import { createElement, isValidElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { errorMessage } from "../../lib/api";
import { tokens, usd } from "../../lib/format";
import { useChatAttach, useCreatePrompt, usePrompt, usePrompts, useProviders, useProvidersModels } from "../../lib/hooks";
import { CatalogModelPicker, Empty, Morph, PageHeader, PageSkeleton, Panel, ScrollArea } from "../../ui";
import { catalogModels, modelRefOf, providerMark } from "../../ui/catalogModels";
import { playgroundStream, usePlaygroundTools } from "./hooks";
import { PromptEditor } from "./PromptEditor";
import type { ChatSettings } from "./settings";
import { ModelSettings } from "./ModelSettings";
import { replyStats, type ReplyStats } from "./stats";
import type { PlaygroundChat, StreamedTool } from "./types";

const Columns = glyph(IconLayoutColumns);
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

/** A lane's model and its conversation: the chat, or lane B of a comparison. */
type Lane = {
  provider: string;
  model: string;
  /** The model's reasoning effort; null = its own (not sent). */
  effort: Effort | null;
  /** The chat as AiChat last settled it, without React nodes. */
  messages: AiChatMessage[];
  /** Each reply's measured stats, by its id (`respond`'s `replyId`). */
  stats: Record<string, ReplyStats>;
};

type Saved = ChatSettings & {
  provider: string;
  model: string;
  /** The model's reasoning effort; null = its own (not sent). */
  effort: Effort | null;
  /** Lane B while comparing: another model answers the same messages beside the chat. */
  compare: Lane | null;
  /** The loaded prompt's user message, offered to send while the chat is empty. */
  template: string;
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
  examples: [],
  tools: [],
  variables: {},
  declared: [],
  temperature: "",
  maxTokens: "",
  retries: "",
  messages: [],
  stats: {},
  compare: null,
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
  const laneA = useRef<AiChatHandle>(null);
  const laneB = useRef<AiChatHandle>(null);
  const [busy, setBusy] = useState({ a: false, b: false });

  const update = (patch: Partial<Saved>) => setSaved((s) => ({ ...s, ...patch }));
  const updateB = (patch: Partial<Lane>) => setSaved((s) => (s.compare ? { ...s, compare: { ...s.compare, ...patch } } : s));
  const enabled = useMemo(() => (providers.data ?? []).filter((p) => p.enabled), [providers.data]);
  // A lane's provider (the one it names, else the first) and model (only the provider's own).
  const pick = (lane: { provider: string; model: string }) => {
    const provider = enabled.find((p) => p.id === lane.provider) ?? enabled[0];
    return { provider, model: provider && provider.id === lane.provider ? lane.model : "" };
  };
  const a = pick(saved);
  const b = saved.compare ? pick(saved.compare) : null;
  const published = (prompts.data ?? []).filter((p) => p.active_version_id);
  // The models their catalog says reason. A reasoning model's reply says "Thinking" beside
  // its mark (AiChat's `models`), then "Thought for Ns" when its provider sent the reasoning
  // to open. A reply with nothing to open has no head (AiChat hides a head with no label),
  // so no mark stands alone above its answer.
  const facts = useProvidersModels(enabled.map((p) => p.id));
  const reasoning = useMemo(() => new Set(facts.flatMap((list) => (list ?? []).filter((m) => m.reasoning).map((m) => m.id))), [facts]);
  const chatModels = useMemo<ChatModel[]>(() => {
    const seen = new Set<string>();
    return catalogModels(enabled, facts, { provider: a.provider?.id ?? "", model: a.model }).flatMap((m) => {
      const id = modelRefOf(m.id).model;
      const owner = enabled.find((p) => p.id === m.provider);
      if (seen.has(id) || !owner || !reasoning.has(id)) return [];
      seen.add(id);
      return [{ id, name: m.name, note: owner.name, mark: createElement(m.mark ?? providerMark(owner)) }];
    });
  }, [enabled, facts, reasoning, a.provider, a.model]);
  const readOnly = (tools.data ?? []).filter((t) => t.read_only);
  // The {{names}} the backend fills: in the system message and in what the user says, the
  // prompt's example turns included.
  const variables = useMemo(
    () =>
      variablesIn(
        saved.system,
        saved.template,
        ...[...saved.examples, ...saved.messages].filter((m) => m.role === "user").map((m) => m.content),
      ),
    [saved.system, saved.template, saved.examples, saved.messages],
  );
  const sentVariables = [...variables, ...saved.declared.filter((name) => !variables.includes(name))];
  const replies = [saved, ...(saved.compare ? [saved.compare] : [])].flatMap((lane) =>
    lane.messages.flatMap((m) => (lane.stats[m.id] ? [lane.stats[m.id]] : [])),
  );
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

  /** One lane's request: its model and effort, and everything else the prompt and the toolbar say. */
  function body(lane: "a" | "b", messages: AiChatMessage[]): PlaygroundChat | null {
    const { provider, model } = lane === "a" ? a : (b ?? { provider: undefined, model: "" });
    const effort = lane === "a" ? saved.effort : saved.compare?.effort;
    if (!provider || !model) return null;
    return {
      provider_id: provider.id,
      model,
      system: saved.system,
      // The prompt's example turns first; then the conversation, where a reply that failed
      // has nothing to send back and the rest go as they were said.
      messages: [
        ...saved.examples.filter((m) => m.content.trim()).map(({ role, content }) => ({ role, content })),
        ...messages
          .filter((m) => m.role === "user" || (m.status !== "error" && m.content))
          .map(({ role, content, attachments }) => {
            const ids = (attachments ?? []).flatMap((att) => (att.id ? [att.id] : []));
            return { role, content, ...(ids.length ? { attachments: ids } : {}) };
          }),
      ],
      variables: Object.fromEntries(sentVariables.map((v) => [v, saved.variables[v] ?? ""])),
      ...(saved.version ? { prompt_version_id: saved.version.id } : {}),
      tools: saved.tools.filter((name) => readOnly.some((t) => t.name === name)),
      ...(saved.temperature !== "" ? { temperature: Number(saved.temperature) } : {}),
      ...(saved.maxTokens !== "" ? { max_tokens: Number(saved.maxTokens) } : {}),
      ...(effort ? { reasoning_effort: effort } : {}),
      ...(saved.retries !== "" ? { retries: Number(saved.retries) } : {}),
    };
  }
  // AiChat keeps the `respond` it was given; it reads the settings as they are when it sends.
  const request = useRef(body);
  useEffect(() => {
    request.current = body;
  });

  // Each lane answers through its own `respond`, and keeps its replies' stats.
  const responders = useMemo(() => {
    const keep = (lane: "a" | "b", replyId: string, stats: ReplyStats) =>
      setSaved((s) =>
        lane === "a"
          ? { ...s, stats: { ...s.stats, [replyId]: stats } }
          : s.compare
            ? { ...s, compare: { ...s.compare, stats: { ...s.compare.stats, [replyId]: stats } } }
            : s,
      );
    const respondIn = (lane: "a" | "b"): ChatRespond =>
      async function* (messages, { signal, replyId }) {
        const sent = request.current(lane, messages);
        if (!sent) {
          yield { type: "error", message: "Choose a model first." };
          return;
        }
        // Until the first piece arrives, the reply says who it waits for.
        yield { type: "status", text: `Waiting for ${sent.model}${sent.tools.length ? ", which may call its tools" : ""}` };
        const started = performance.now();
        let firstToken: number | undefined;
        let thinking = false;
        try {
          for await (const event of playgroundStream(sent, signal)) {
            if (event.type === "reasoning") {
              if (!thinking) yield { type: "status", text: null };
              thinking = true;
              yield { type: "reasoning", delta: event.delta };
            } else if (event.type === "text") {
              // AiChat ends the reasoning it was sent here: its line says how long it took.
              if (firstToken === undefined) {
                firstToken = performance.now() - started;
                yield { type: "status", text: null };
              }
              yield { type: "text", delta: event.delta };
            } else if (event.type === "tool") {
              yield { type: "tool", tool: toolChip(event.tool) };
            } else if (event.type === "done") {
              const { reply } = event;
              keep(lane, replyId, {
                latency_ms: reply.latency_ms,
                usage: reply.usage,
                cost_usd: reply.cost_usd,
                model: reply.model,
                rates: reply.rates,
                first_token_ms: firstToken === undefined ? undefined : Math.round(firstToken),
              });
            } else {
              yield { type: "error", message: event.message };
              return;
            }
          }
        } catch (error) {
          if (signal.aborted) throw error;
          yield { type: "error", message: errorMessage(error) };
        }
      };
    return { a: respondIn("a"), b: respondIn("b") };
  }, []);

  // Stats go with the replies that are still in the chat.
  const settleA = useCallback((messages: AiChatMessage[]) => {
    setSaved((s) => ({
      ...s,
      messages: plain(messages),
      stats: Object.fromEntries(messages.flatMap((m) => (s.stats[m.id] ? [[m.id, s.stats[m.id]]] : []))),
    }));
  }, []);
  const settleB = useCallback((messages: AiChatMessage[]) => {
    setSaved((s) =>
      s.compare
        ? {
            ...s,
            compare: {
              ...s.compare,
              messages: plain(messages),
              stats: Object.fromEntries(messages.flatMap((m) => (s.compare?.stats[m.id] ? [[m.id, s.compare.stats[m.id]]] : []))),
            },
          }
        : s,
    );
  }, []);

  // Comparing starts lane B on lane A's model and conversation, so both answer the same thing.
  const compare = (on: boolean) =>
    setSaved((s) =>
      on
        ? { ...s, compare: { provider: a.provider?.id ?? "", model: a.model, effort: s.effort, messages: plain(s.messages), stats: {} } }
        : { ...s, compare: null },
    );

  const starters: ChatSuggestion[] = STARTERS.filter((st) => !st.tool || readOnly.some((t) => t.name === st.tool)).map(({ text, tool }) => ({
    label: text,
    icon: tool ? createElement(Wrench) : undefined,
    onSelect: tool ? () => offer(tool, true) : undefined,
  }));
  // A loaded prompt's user message comes first: its {{variables}} are in the prompt editor.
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

  // In the panel, as wide as the fields under it; above a lane, a pill.
  const pickerA = (rowed: boolean) => (
    <CatalogModelPicker
      pill={!rowed}
      bare={rowed}
      id={rowed ? "playground-model" : undefined}
      size="sm"
      providers={enabled}
      value={{ provider: a.provider?.id ?? "", model: a.model }}
      onValueChange={(next) => update(next)}
      effort={saved.effort}
      onEffortChange={(effort) => update({ effort })}
    />
  );
  const meta = (stats: Record<string, ReplyStats>) => (message: AiChatMessage) =>
    stats[message.id] && <GenerationStats variant="inline" {...replyStats(stats[message.id])} />;

  return (
    <>
      <PageHeader
        title="Playground"
        description="Talk to a model with a system message, example turns, variables and tools, or compare two side by side. Every request lands in Usage."
        actions={
          <>
            {replies.length > 0 && (
              <span className="hidden text-xs text-muted tabular-nums sm:inline">
                <Morph>{`${replies.length} ${replies.length === 1 ? "reply" : "replies"} · ${tokens(used)} tok · ${spent === null ? "unpriced" : usd(spent, { precise: true })}`}</Morph>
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
            <Button size="sm" variant={saved.compare ? "primary" : "secondary"} aria-pressed={!!saved.compare} onClick={() => compare(!saved.compare)}>
              <Columns /> Compare
            </Button>
          </>
        }
      />
      <div className="studio">
        <Panel className="studio-panel" bodyClassName="flex min-h-0 flex-col">
          <ScrollArea className="min-h-0 flex-1">
            <div className="space-y-5 p-4">
              <ModelSettings saved={saved} update={update} tools={readOnly} offer={offer} model={saved.compare ? undefined : pickerA(true)} />
              <PromptEditor saved={saved} update={update} variables={variables} />
            </div>
          </ScrollArea>
        </Panel>
          {saved.compare && b ? (
            <div className="studio-chat studio-compare">
              <div className="studio-lanes">
                <AiChat
                  ref={laneA}
                  label="Chat A"
                  composer={false}
                  fill
                  initialMessages={saved.messages}
                  respond={responders.a}
                  models={chatModels}
                  model={a.model || undefined}
                  modelPicker={<LaneHead name="A">{pickerA(false)}</LaneHead>}
                  greeting="Model A"
                  onMessagesChange={settleA}
                  onBusyChange={(on) => setBusy((was) => ({ ...was, a: on }))}
                  renderMeta={meta(saved.stats)}
                />
                <AiChat
                  ref={laneB}
                  label="Chat B"
                  composer={false}
                  fill
                  initialMessages={saved.compare.messages}
                  respond={responders.b}
                  models={chatModels}
                  model={b.model || undefined}
                  modelPicker={
                    <LaneHead name="B">
                      <CatalogModelPicker
                        pill
                        size="sm"
                        providers={enabled}
                        value={{ provider: b.provider?.id ?? "", model: b.model }}
                        onValueChange={(next) => updateB(next)}
                        effort={saved.compare.effort}
                        onEffortChange={(effort) => updateB({ effort })}
                      />
                    </LaneHead>
                  }
                  greeting="Model B"
                  onMessagesChange={settleB}
                  onBusyChange={(on) => setBusy((was) => ({ ...was, b: on }))}
                  renderMeta={meta(saved.compare.stats)}
                />
              </div>
              <ChatComposer
                busy={busy.a || busy.b}
                placeholder="Write a message to both… drop or paste images to attach them."
                onAttach={upload}
                accept={ACCEPT}
                onSend={(text, attachments) => {
                  laneA.current?.send(text, attachments);
                  laneB.current?.send(text, attachments);
                }}
                onStop={() => {
                  laneA.current?.stop();
                  laneB.current?.stop();
                }}
              />
            </div>
          ) : (
            <AiChat
              className="studio-chat"
              label="Chat"
              initialMessages={saved.messages}
              respond={responders.a}
              models={chatModels}
              model={a.model || undefined}
              // The model is picked in the panel; the chat's head only says which one answers.
              modelPicker={
                <span className="truncate text-xs text-muted">{a.model ? `${a.provider?.name} · ${a.model}` : "Pick a model in the panel"}</span>
              }
              greeting="What should we try?"
              placeholder="Write a message… drop or paste images to attach them."
              suggestions={suggestions}
              onAttach={upload}
              accept={ACCEPT}
              onMessagesChange={settleA}
              renderMeta={meta(saved.stats)}
            />
          )}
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

/** A lane's head in a comparison: its letter, then its model's picker. */
function LaneHead({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="studio-lane-name" aria-hidden="true">
        {name}
      </span>
      {children}
    </span>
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
