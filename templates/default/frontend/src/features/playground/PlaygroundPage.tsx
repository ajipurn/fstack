import { ArrowRotateLeft, ArrowUp, FloppyDisk, Paperclip, Square, TrashBin, Wrench, Xmark } from "@gravity-ui/icons";
import { Disclosure } from "pui/accordion";
import { Button, ButtonLink, IconButton } from "pui/button";
import { Checkbox } from "pui/checkbox";
import { Dialog, DialogContent } from "pui/dialog";
import { FileButton, FileDropzone } from "pui/file-dropzone";
import { GenerationStats } from "pui/generation-stats";
import { Input } from "pui/input";
import { Select } from "pui/select";
import { Textarea } from "pui/textarea";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { errorMessage } from "../../lib/api";
import { ms, tokens, usd } from "../../lib/format";
import { useAttach, useCreatePrompt, usePrompt, usePrompts, useProviders } from "../../lib/hooks";
import { play } from "../../lib/sound";
import type { StoredFile } from "../../lib/types";
import { Chip, CodeBlock, CopyButton, Empty, Field, Kbd, ModelPicker, Morph, PageHeader, Panel, Skeleton } from "../../ui";
import { usePlaygroundChat, usePlaygroundTools } from "./hooks";
import { modelFamily, replyStats, statsModel, type ReplyStats } from "./stats";
import type { ChatMessage, PlaygroundChat, ToolRun } from "./types";

const IMAGES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const ACCEPT = IMAGES.join(",");
const PLACEHOLDER = /\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g;
const NO_PROMPT = "__none";
const SAVED_KEY = "playground.v1";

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

  const update = (patch: Partial<Saved>) => setSaved((s) => ({ ...s, ...patch }));
  const enabled = (providers.data ?? []).filter((p) => p.enabled);
  const provider = enabled.find((p) => p.id === saved.provider) ?? enabled[0];
  const model = provider && provider.id === saved.provider ? saved.model : "";
  const published = (prompts.data ?? []).filter((p) => p.active_version_id);
  const readOnly = (tools.data ?? []).filter((t) => t.read_only);
  const variables = useMemo(
    () => variablesIn(saved.system, draft, ...saved.messages.filter((m) => m.role === "user").map((m) => m.content)),
    [saved.system, saved.messages, draft],
  );
  const tuned = saved.temperature !== "" || saved.maxTokens !== "" || saved.retries !== "";
  const spent = saved.messages.reduce<number | null>(
    (sum, m) => (m.stats ? (sum === null || m.stats.cost_usd === null ? null : sum + m.stats.cost_usd) : sum),
    0,
  );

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
        play("success");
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
      onError: (error) => {
        if (!(error instanceof DOMException)) play("error");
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
          <ButtonLink href="/configure/providers" variant="secondary">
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
          <Button variant="secondary" onClick={() => setSaving(true)} disabled={!saved.system && !saved.messages.length && !draft}>
            <FloppyDisk /> Save as prompt
          </Button>
        }
      />
      <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-[22rem_minmax(0,1fr)]">
        <Panel title="Settings" bodyClassName="p-4 space-y-4">
          <Select
            label="Provider"
            value={provider?.id ?? ""}
            onValueChange={(id) => update({ provider: id, model: "" })}
            options={enabled.map((p) => ({
              value: p.id,
              label: p.name,
              description: p.models.length ? `${p.models.length} models` : "no models loaded",
            }))}
          />
          <ModelPicker
            label="Model"
            description={provider && !provider.models.length ? "No models loaded: type an id, or load them in Configure → Providers." : undefined}
            models={provider?.models ?? []}
            value={model}
            disabled={!provider}
            onValueChange={(next) => provider && update({ provider: provider.id, model: next })}
          />
          <Select
            label="Start from a prompt"
            description={saved.version ? `Requests are recorded under ${saved.version.key} v${saved.version.version}.` : undefined}
            value={saved.version?.key ?? NO_PROMPT}
            onValueChange={(key) => (key === NO_PROMPT ? update({ version: null }) : setParams({ prompt: key }))}
            options={[
              { value: NO_PROMPT, label: "None" },
              ...published.map((p) => ({ value: p.key, label: p.name, description: `v${p.active_version}` })),
            ]}
          />
          <Textarea
            label="System message"
            rows={6}
            placeholder="How the model should behave: tone, tools, answer format."
            value={saved.system}
            onChange={(e) => update({ system: e.target.value, version: null })}
          />
          {variables.length > 0 && (
            <div className="space-y-3">
              {variables.map((name) => (
                <Input
                  key={name}
                  label={<span className="mono">{`{{${name}}}`}</span>}
                  value={saved.variables[name] ?? ""}
                  onChange={(e) => update({ variables: { ...saved.variables, [name]: e.target.value } })}
                />
              ))}
            </div>
          )}
          {readOnly.length > 0 && (
            <Field label="Tools">
              <div className="flex flex-col gap-1">
                {readOnly.map((tool) => (
                  <Checkbox
                    key={tool.name}
                    label={<span className="mono text-xs">{tool.name}</span>}
                    description={tool.description}
                    checked={saved.tools.includes(tool.name)}
                    onCheckedChange={(on) => update({ tools: on ? [...saved.tools, tool.name] : saved.tools.filter((t) => t !== tool.name) })}
                  />
                ))}
              </div>
            </Field>
          )}
          <Disclosure title={<>Advanced{tuned && <Chip tone="accent" className="ml-1">custom</Chip>}</>}>
            <div className="grid grid-cols-2 gap-x-3 gap-y-4 items-start">
              <Input
                label="Temperature"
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
                type="number"
                min={1}
                step={1}
                placeholder="Model default"
                value={saved.maxTokens}
                onChange={(e) => update({ maxTokens: e.target.value })}
              />
              <Input
                label="Retries"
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
        </Panel>

        <Panel
          title="Conversation"
          actions={
            saved.messages.length > 0 && (
              <Button size="sm" variant="ghost" disabled={chat.isPending} onClick={() => update({ messages: [] })}>
                <TrashBin /> Clear
              </Button>
            )
          }
          footer={
            <div className="flex w-full flex-wrap items-center gap-x-5 gap-y-1 tabular-nums">
              <span>
                Last turn <Morph className="text-ink">{last?.stats ? `${ms(last.stats.latency_ms)} · ${tokens(last.stats.usage.total_tokens)} tok` : "—"}</Morph>
              </span>
              <span>
                Conversation <Morph className="text-ink">{spent === null ? "unpriced" : usd(spent, { precise: true })}</Morph>
              </span>
            </div>
          }
        >
          <div className="min-h-[20rem] space-y-4 p-4">
            {saved.messages.length === 0 && !chat.isPending && (
              <div className="grid h-[16rem] place-items-center text-center text-sm text-muted">
                Your conversation shows up here. Write a message below; ⌘↵ sends it.
              </div>
            )}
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
          <div className="m-3 mt-0">
            <FileDropzone accept={ACCEPT} onFiles={addFiles} label="Drop images to attach">
              <div className="space-y-2 rounded-2xl border border-line p-2">
                {(files.length > 0 || uploading > 0) && (
                  <div className="flex flex-wrap gap-2">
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
                {attach.isError && <div className="text-xs text-danger-ink">{errorMessage(attach.error)}</div>}
                <Textarea
                  label="Message"
                  hideLabel
                  rows={3}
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
                  <FileButton accept={ACCEPT} multiple onFiles={addFiles} size="sm" variant="ghost" aria-label="Attach images">
                    <Paperclip /> Attach
                  </FileButton>
                  <span className="mr-auto text-xs text-muted">{saved.tools.length ? `${saved.tools.length} tools offered` : null}</span>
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
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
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
