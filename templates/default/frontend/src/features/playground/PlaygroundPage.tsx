import { ArrowRotateLeft, ArrowUp, ChevronDown, FileText, FloppyDisk, Paperclip, Square, TrashBin, Wrench, Xmark } from "@gravity-ui/icons";
import { Disclosure } from "pui/accordion";
import { Button, ButtonLink, IconButton } from "pui/button";
import { Dialog, DialogContent } from "pui/dialog";
import { DropdownMenu } from "pui/dropdown-menu";
import { FileButton, FileDropzone } from "pui/file-dropzone";
import { GenerationStats } from "pui/generation-stats";
import { Input } from "pui/input";
import { Switch } from "pui/switch";
import { Textarea } from "pui/textarea";
import { Tooltip } from "pui/tooltip";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { errorMessage } from "../../lib/api";
import { tokens, usd } from "../../lib/format";
import { useAttach, useCreatePrompt, usePrompt, usePrompts, useProviders } from "../../lib/hooks";
import type { StoredFile } from "../../lib/types";
import { CatalogModelPicker, Chip, CodeBlock, CopyButton, Empty, Field, Kbd, Morph, PageHeader, Panel, ScrollArea, Skeleton } from "../../ui";
import { usePlaygroundChat, usePlaygroundTools } from "./hooks";
import { modelFamily, replyStats, statsModel, type ReplyStats } from "./stats";
import type { ChatMessage, PlaygroundChat, ToolRun } from "./types";

const IMAGES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const ACCEPT = IMAGES.join(",");
const PLACEHOLDER = /\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g;
const NO_PROMPT = "__none";
const SAVED_KEY = "playground.v1";

/** What an empty conversation offers to start with. One that needs a tool turns it on, and
 *  shows only while that read-only tool is registered (`services/tools.py`). */
const STARTERS: { text: string; tool?: string }[] = [
  { text: "What's the date and time in UTC right now?", tool: "current_time" },
  { text: "How much did I spend on models over the last 7 days?", tool: "usage_summary" },
  { text: "Explain what a system message does, in two sentences." },
];

type Shown = ChatMessage & { files?: StoredFile[]; tools?: ToolRun[]; stats?: ReplyStats };

type Saved = {
  provider: string;
  model: string;
  system: string;
  /** The prompt version the system message came from, until it is edited. */
  version: { id: string; key: string; version: number } | null;
  tools: string[];
  variables: Record<string, string>;
  temperature: string;
  maxTokens: string;
  retries: string;
  messages: Shown[];
};

const EMPTY: Saved = {
  provider: "",
  model: "",
  system: "",
  version: null,
  tools: [],
  variables: {},
  temperature: "",
  maxTokens: "",
  retries: "",
  messages: [],
};

function readSaved(): Saved {
  try {
    const value = JSON.parse(localStorage.getItem(SAVED_KEY) ?? "null");
    if (value && typeof value === "object") return { ...EMPTY, ...value };
  } catch {
    // private window or blocked storage: start empty
  }
  return EMPTY;
}

function variablesIn(...texts: string[]): string[] {
  const seen = new Set<string>();
  for (const text of texts) for (const match of text.matchAll(PLACEHOLDER)) seen.add(match[1]);
  return [...seen];
}

/**
 * Talk to any provider's model: a system message, the conversation, images, read-only
 * tools and the model's settings. The conversation stays in this browser; every request is
 * in Usage, under the prompt version the system message came from or `:playground`.
 */
export function PlaygroundPage() {
  const [params, setParams] = useSearchParams();
  const providers = useProviders();
  const prompts = usePrompts();
  const tools = usePlaygroundTools();
  const chat = usePlaygroundChat();
  const attach = useAttach();
  const [saved, setSaved] = useState<Saved>(readSaved);
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<StoredFile[]>([]);
  const [uploading, setUploading] = useState(0);
  const [saving, setSaving] = useState(false);
  const [sentAt, setSentAt] = useState(0);
  const bottom = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const update = (patch: Partial<Saved>) => setSaved((s) => ({ ...s, ...patch }));
  const enabled = useMemo(() => (providers.data ?? []).filter((p) => p.enabled), [providers.data]);
  const provider = enabled.find((p) => p.id === saved.provider) ?? enabled[0];
  const model = provider && provider.id === saved.provider ? saved.model : "";
  const published = (prompts.data ?? []).filter((p) => p.active_version_id);
  const readOnly = (tools.data ?? []).filter((t) => t.read_only);
  const variables = useMemo(
    () => variablesIn(saved.system, draft, ...saved.messages.filter((m) => m.role === "user").map((m) => m.content)),
    [saved.system, saved.messages, draft],
  );
  const tuned = saved.temperature !== "" || saved.maxTokens !== "" || saved.retries !== "";
  const replies = saved.messages.flatMap((m) => (m.stats ? [m.stats] : []));
  const turns = replies.length;
  const used = replies.reduce((sum, r) => sum + r.usage.total_tokens, 0);
  const spent = replies.reduce<number | null>((sum, r) => (sum === null || r.cost_usd === null ? null : sum + r.cost_usd), 0);
  const starters = STARTERS.filter((s) => !s.tool || readOnly.some((t) => t.name === s.tool));
  const offer = (name: string, on: boolean) =>
    update({ tools: on ? [...saved.tools.filter((t) => t !== name), name] : saved.tools.filter((t) => t !== name) });

  // A prompt to start from: ?prompt=<key> (Prompts → Open in Playground) loads its active version.
  const asked = params.get("prompt") ?? "";
  const loading = usePrompt(asked);
  useEffect(() => {
    const detail = loading.data;
    const active = detail?.versions.find((v) => v.id === detail.active_version_id);
    if (!detail || !active) return;
    setSaved((s) => ({ ...s, system: active.system, version: { id: active.id, key: detail.key, version: active.version } }));
    if (!saved.messages.length) setDraft(active.user_template);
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

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [saved.messages.length, chat.isPending]);

  function body(messages: Shown[]): PlaygroundChat | null {
    if (!provider || !model) return null;
    return {
      provider_id: provider.id,
      model,
      system: saved.system,
      messages: messages.map(({ role, content, attachments }) => ({ role, content, ...(attachments?.length ? { attachments } : {}) })),
      variables: Object.fromEntries(variables.map((v) => [v, saved.variables[v] ?? ""])),
      ...(saved.version ? { prompt_version_id: saved.version.id } : {}),
      tools: saved.tools.filter((name) => readOnly.some((t) => t.name === name)),
      ...(saved.temperature !== "" ? { temperature: Number(saved.temperature) } : {}),
      ...(saved.maxTokens !== "" ? { max_tokens: Number(saved.maxTokens) } : {}),
      ...(saved.retries !== "" ? { retries: Number(saved.retries) } : {}),
    };
  }

  function ask(messages: Shown[]) {
    const request = body(messages);
    if (!request || chat.isPending) return;
    setSentAt(Date.now());
    chat.mutate(request, {
      onSuccess: (reply) => {
        setSaved((s) => ({
          ...s,
          messages: [
            ...messages,
            {
              role: "assistant",
              content: reply.message.content,
              tools: reply.tool_calls,
              stats: { latency_ms: reply.latency_ms, usage: reply.usage, cost_usd: reply.cost_usd, model: reply.model },
            },
          ],
        }));
      },
    });
  }

  function send() {
    if (!draft.trim() && !files.length) return;
    const next: Shown[] = [
      ...saved.messages,
      { role: "user", content: draft, attachments: files.map((f) => f.id), files },
    ];
    update({ messages: next });
    setDraft("");
    setFiles([]);
    ask(next);
  }

  function start({ text, tool }: (typeof STARTERS)[number]) {
    setDraft(text);
    if (tool && !saved.tools.includes(tool)) offer(tool, true);
    input.current?.focus();
  }

  function addFiles(list: File[]) {
    // mutateAsync per file: a per-call onSuccess of `mutate` fires for the last call only.
    for (const file of list) {
      setUploading((n) => n + 1);
      void attach
        .mutateAsync(file)
        .then((stored) => setFiles((f) => [...f, stored]), () => undefined)
        .finally(() => setUploading((n) => n - 1));
    }
  }

  const canSend = !!provider && !!model && (draft.trim() !== "" || files.length > 0) && uploading === 0;
  const last = saved.messages[saved.messages.length - 1];
  const failed = !chat.isPending && chat.isError && last?.role === "user";

  if (providers.isPending) return <Skeleton className="h-96" />;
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
                  onValueChange: (key) => (key === NO_PROMPT ? update({ version: null }) : setParams({ prompt: key })),
                  options: [
                    { value: NO_PROMPT, label: "None", description: "Requests are recorded under :playground" },
                    ...published.map((p) => ({ value: p.key, label: p.name, description: `${p.key} · v${p.active_version}` })),
                  ],
                },
              ]}
            />
            <Button size="sm" variant="secondary" onClick={() => setSaving(true)} disabled={!saved.system && !saved.messages.length && !draft}>
              <FloppyDisk /> Save as prompt
            </Button>
          </>
        }
      />
      <div className="workbench">
        <Panel
          bodyClassName="flex min-h-0 flex-col"
          title="Conversation"
          actions={
            saved.messages.length > 0 && (
              <>
                {turns > 0 && (
                  <span className="hidden text-xs text-muted tabular-nums sm:inline">
                    <Morph>{`${turns} ${turns === 1 ? "turn" : "turns"} · ${tokens(used)} tok · ${spent === null ? "unpriced" : usd(spent, { precise: true })}`}</Morph>
                  </span>
                )}
                <Button size="sm" variant="ghost" disabled={chat.isPending} onClick={() => update({ messages: [] })}>
                  <TrashBin /> Clear
                </Button>
              </>
            )
          }
        >
          {saved.messages.length === 0 && !chat.isPending ? (
            <div className="grid flex-1 place-items-center p-6 text-center">
              <div className="min-w-0 max-w-full space-y-3">
                <p className="text-sm text-muted">Your conversation shows up here. Write a message below; ⌘↵ sends it.</p>
                {starters.length > 0 && (
                  <div className="flex flex-col items-center gap-1.5">
                    {starters.map((starter) => (
                      <Button key={starter.text} size="sm" variant="secondary" className="max-w-full" onClick={() => start(starter)}>
                        {starter.tool && <Wrench />}
                        <span className="truncate">{starter.text}</span>
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <ScrollArea
              className="min-h-0 flex-1"
              // A conversation opens at its latest turn.
              events={{
                initialized: (os) => {
                  const { viewport } = os.elements();
                  viewport.scrollTop = viewport.scrollHeight;
                },
              }}
            >
              <div className="space-y-4 p-4">
                {saved.messages.map((message, index) => (
                  <Message
                    key={index}
                    message={message}
                    onRemove={chat.isPending ? undefined : () => update({ messages: saved.messages.filter((_, i) => i !== index) })}
                  />
                ))}
                {chat.isPending && (
                  <div className="space-y-2.5">
                    <Skeleton className="h-4 w-3/4" />
                    <Skeleton className="h-4 w-2/3" />
                    <GenerationStats variant="inline" status="waiting" startedAt={sentAt} model={statsModel(model)} />
                  </div>
                )}
                {chat.stopped && !chat.isPending && <div className="code fade-up">Stopped. A request already sent still finishes and shows up in Usage.</div>}
                {failed && !chat.stopped && (
                  <div className="code !bg-danger-soft !text-danger-ink fade-up flex items-start justify-between gap-3">
                    <span>{errorMessage(chat.error)}</span>
                    <Button size="xs" variant="secondary" onClick={() => ask(saved.messages)}>
                      <ArrowRotateLeft /> Retry
                    </Button>
                  </div>
                )}
                <div ref={bottom} />
              </div>
            </ScrollArea>
          )}
          <div className="p-3 pt-0">
            <FileDropzone accept={ACCEPT} onFiles={addFiles} label="Drop images to attach">
              <div className="composer space-y-1 p-1.5">
                {(files.length > 0 || uploading > 0) && (
                  <div className="flex flex-wrap gap-2 p-1.5">
                    {files.map((file) => (
                      <span key={file.id} className="relative">
                        <img src={file.url} alt={file.filename} className="size-14 rounded-md object-cover ring-1 ring-line" />
                        <button
                          type="button"
                          aria-label={`Remove ${file.filename}`}
                          className="absolute -right-1.5 -top-1.5 grid size-5 place-items-center rounded-full bg-surface text-muted ring-1 ring-line [&_svg]:size-3"
                          onClick={() => setFiles((f) => f.filter((x) => x.id !== file.id))}
                        >
                          <Xmark />
                        </button>
                      </span>
                    ))}
                    {Array.from({ length: uploading }, (_, i) => (
                      <Skeleton key={i} className="size-14" />
                    ))}
                  </div>
                )}
                {attach.isError && <div className="px-1.5 text-xs text-danger-ink">{errorMessage(attach.error)}</div>}
                <Textarea
                  ref={input}
                  label="Message"
                  hideLabel
                  size="sm"
                  rows={2}
                  resize="none"
                  className="composer-input"
                  placeholder="Write a message… drop or paste images to attach them."
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onPaste={(e) => {
                    const pasted = Array.from(e.clipboardData.files).filter((f) => IMAGES.includes(f.type));
                    if (pasted.length) {
                      e.preventDefault();
                      addFiles(pasted);
                    }
                  }}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && canSend && !chat.isPending) {
                      e.preventDefault();
                      send();
                    }
                    if (e.key === "Escape" && chat.isPending) chat.stop();
                  }}
                />
                <div className="flex items-center gap-2">
                  <Tooltip content="Attach images">
                    <FileButton accept={ACCEPT} multiple onFiles={addFiles} size="sm" variant="ghost" aria-label="Attach images">
                      <Paperclip />
                    </FileButton>
                  </Tooltip>
                  <span className="mr-auto text-xs text-muted">{saved.tools.length ? `${saved.tools.length} ${saved.tools.length === 1 ? "tool" : "tools"} offered` : null}</span>
                  {chat.isPending ? (
                    <Button size="sm" variant="secondary" onClick={() => chat.stop()}>
                      <Square /> Stop <Kbd>Esc</Kbd>
                    </Button>
                  ) : (
                    <Button size="sm" variant="primary" disabled={!canSend} onClick={send}>
                      <ArrowUp /> Send <Kbd>⌘↵</Kbd>
                    </Button>
                  )}
                </div>
              </div>
            </FileDropzone>
          </div>
        </Panel>

        <Panel bodyClassName="flex min-h-0 flex-col" title="Settings">
          <ScrollArea className="min-h-0 flex-1">
            <div className="space-y-4 p-4">
              <CatalogModelPicker
                providers={enabled}
                value={{ provider: provider?.id ?? "", model }}
                onValueChange={(next) => update(next)}
                size="sm"
              />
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
      <SaveAsPrompt open={saving} onOpenChange={setSaving} system={saved.system} userTemplate={firstUser(saved.messages) ?? draft} />
    </>
  );
}

function firstUser(messages: Shown[]): string | undefined {
  return messages.find((m) => m.role === "user" && m.content.trim())?.content;
}

function Message({ message, onRemove }: { message: Shown; onRemove?: () => void }) {
  const user = message.role === "user";
  return (
    <div className="group fade-up space-y-1.5">
      <div className="flex items-center gap-2 text-xs">
        <span className="font-medium text-ink-2">{user ? "User" : "Assistant"}</span>
        {message.stats && !modelFamily(message.stats.model) && <span className="mono text-2xs text-muted">{message.stats.model}</span>}
        <span className="ml-auto flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
          {!user && message.content && <CopyButton size="xs" text={message.content} />}
          {onRemove && (
            <IconButton size="xs" variant="ghost" aria-label="Remove message" onClick={onRemove}>
              <TrashBin />
            </IconButton>
          )}
        </span>
      </div>
      {message.tools?.map((run, i) => (
        <Disclosure
          key={i}
          title={
            <span className="flex items-center gap-2">
              <Wrench className="size-3.5" />
              <span className="mono text-xs">{run.name}</span>
              <Chip tone={run.ok ? "ok" : "warn"}>{run.ok ? "ran" : "failed"}</Chip>
            </span>
          }
        >
          <div className="space-y-2">
            <CodeBlock title="Arguments" text={JSON.stringify(run.arguments, null, 2)} />
            <CodeBlock title="Answer" tone={run.ok ? "ok" : "danger"} text={run.output} />
          </div>
        </Disclosure>
      ))}
      {message.files && message.files.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {message.files.map((file) => (
            <a key={file.id} href={file.url} target="_blank" rel="noreferrer">
              <img src={file.url} alt={file.filename} className="size-20 rounded-md object-cover ring-1 ring-line" />
            </a>
          ))}
        </div>
      )}
      {message.content && (
        <div className={user ? "whitespace-pre-wrap rounded-lg bg-surface-2 px-3 py-2 text-sm" : "whitespace-pre-wrap text-sm text-ink"}>{message.content}</div>
      )}
      {message.stats && <GenerationStats variant="inline" {...replyStats(message.stats)} />}
    </div>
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
