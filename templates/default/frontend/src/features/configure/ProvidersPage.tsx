import { IconLock } from "@tabler/icons-react";
import { Disclosure } from "@/components/pui/accordion/accordion";
import { MODEL_MARKS, type ModelMarkKey } from "@/components/pui/model-marks/model-marks";
import { SearchField } from "@/components/pui/search-field/search-field";
import { Tooltip } from "@/components/pui/tooltip/tooltip";
import { ArrowLeft, glyph, Ellipsis, PlugConnection, Plus } from "../../ui/icons";
import { Button, IconButton } from "@/components/pui/button/button";
import { ConfirmDialog, Dialog, DialogContent } from "@/components/pui/dialog/dialog";
import { DropdownMenu } from "@/components/pui/dropdown-menu/dropdown-menu";
import { Input } from "@/components/pui/input/input";
import { PasswordField } from "@/components/pui/password-field/password-field";
import { SegmentedControl } from "@/components/pui/segmented-control/segmented-control";
import { Select } from "@/components/pui/select/select";
import { Switch } from "@/components/pui/switch/switch";
import { createElement, useCallback, useEffect, useRef, useState } from "react";
import { useCan } from "../../app/session";
import { ago } from "../../lib/format";
import { foundryMatch, isFoundry, isMantle, isWorkersAi, MANTLE_HOST, WORKERS_AI_URL } from "../../lib/platforms";
import { useDeleteProvider, useProbe, useProviders, useSaveProvider, type ProviderInput } from "../../lib/hooks";
import type { MediaCapability, Provider, ProviderKind } from "../../lib/types";
import {
  Chip,
  cn,
  Dot,
  Empty,
  Field,
  PageHeader,
  Panel,
  providerMark,
  ScrollArea,
  PanelSkeleton,
  TablePager,
  pageRows,
  usePager,
} from "../../ui";

const Lock = glyph(IconLock);
const DEFAULT_ENDPOINT: Record<ProviderKind, string> = {
  openai: "api.openai.com/v1",
  anthropic: "api.anthropic.com",
  google: "generativelanguage.googleapis.com",
  bedrock: "Amazon Bedrock",
};

// Bedrock Mantle is Bedrock's OpenAI-compatible endpoint (Bedrock API key, Chat
// Completions or Responses). It is stored as an "openai" provider pointed at
// bedrock-mantle.<region>.api.aws and shown here as a Bedrock API option.
const mantleUrl = (region: string) => `https://bedrock-mantle.${region || "us-east-1"}.api.aws/v1`;

// Cloudflare Workers AI is OpenAI-compatible at a URL that carries the account id.
// It is stored as an "openai" provider and edited here by account id.
const workersAiUrl = (account: string) => `https://api.cloudflare.com/client/v4/accounts/${account.trim()}/ai/v1`;

// Microsoft Foundry serves a resource's GPT and Foundry Models (DeepSeek, Grok, …) on its
// OpenAI v1 endpoint and Claude on its Anthropic endpoint: stored as "openai" and
// "anthropic" providers at those URLs. Models are deployment names, typed in: an API
// key can't list a resource's deployments.
const foundryUrl = (api: FoundryApi, resource: string) =>
  api === "claude" ? `https://${resource}.services.ai.azure.com/anthropic` : `https://${resource}.openai.azure.com/openai/v1`;
/** A resource name, or the subdomain of a pasted endpoint (portal → Keys and Endpoint). */
const resourceName = (value: string) =>
  (
    value.trim().match(/^(?:https?:\/\/)?([a-z0-9-]+)\.(?:openai|services\.ai|cognitiveservices)\.azure\.com/i)?.[1] ?? value.trim()
  ).toLowerCase();
const splitDeployments = (value: string) => [...new Set(value.split(/[\s,]+/).filter(Boolean))];
/** The saved URL while it still names this API and resource, else the documented one.
 *  A blank resource gets a placeholder the API rejects with the expected URL. */
function foundryBaseUrl(form: Form) {
  const resource = resourceName(form.resource) || "<resource>";
  const saved = foundryMatch({ kind: form.foundry_api === "claude" ? "anthropic" : "openai", base_url: form.base_url });
  return saved?.[1]?.toLowerCase() === resource ? form.base_url : foundryUrl(form.foundry_api, resource);
}

type Preset = { id: string; mark: ModelMarkKey; label: string; description: string; form: Partial<Form> };
// `label` is also the new provider's name, which code runs prompts on it by.
const PRESETS: Preset[] = [
  {
    id: "openai",
    mark: "openai",
    label: "OpenAI",
    description: "api.openai.com, or any OpenAI-compatible endpoint",
    form: { kind: "openai", base_url: "", catalog_id: "openai" },
  },
  {
    id: "anthropic",
    mark: "anthropic",
    label: "Anthropic",
    description: "api.anthropic.com, or a compatible endpoint",
    form: { kind: "anthropic", base_url: "", catalog_id: "anthropic" },
  },
  {
    id: "bedrock",
    mark: "bedrock",
    label: "Bedrock",
    description: "Amazon Bedrock: Converse, or Mantle with an API key",
    form: { kind: "bedrock", region: "us-east-1", catalog_id: "amazon-bedrock" },
  },
  { id: "google", mark: "gemini", label: "Gemini", description: "Google's Gemini API", form: { kind: "google", catalog_id: "google" } },
  {
    id: "workers-ai",
    mark: "workers-ai",
    label: "Workers AI",
    description: "Cloudflare Workers AI: an account and an API token",
    form: { kind: "cloudflare", catalog_id: "cloudflare-workers-ai" },
  },
  {
    id: "foundry",
    mark: "azure-ai",
    label: "Microsoft Foundry",
    description: "A resource's OpenAI v1 or Claude endpoint",
    form: { kind: "foundry", foundry_api: "openai", catalog_id: "azure" },
  },
];
const CUSTOM: Preset = {
  id: "custom",
  mark: "openai",
  label: "OpenAI-compatible",
  description: "Custom endpoint",
  form: { kind: "openai" },
};

// The models.dev catalogs prices come from (the backend's CATALOGS).
const CATALOGS = [
  { value: "openai", label: "OpenAI" },
  { value: "anthropic", label: "Anthropic" },
  { value: "google", label: "Google" },
  { value: "amazon-bedrock", label: "Amazon Bedrock" },
  { value: "azure", label: "Microsoft Foundry" },
  { value: "cloudflare-workers-ai", label: "Cloudflare Workers AI" },
].map((c) => ({ ...c, description: c.value }));

type BedrockApi = "converse" | "mantle";
type FoundryApi = "openai" | "claude";

type Form = {
  name: string;
  /** "cloudflare" is Workers AI: saved as kind "openai" with the account's URL.
   *  "foundry" is Microsoft Foundry: saved as "openai" or "anthropic" with the resource's URL. */
  kind: ProviderKind | "cloudflare" | "foundry";
  /** Only for kind "bedrock": Converse (AWS credentials) or Mantle (OpenAI-compatible). */
  bedrock_api: BedrockApi;
  /** Only for kind "cloudflare": the account id in the Workers AI URL. */
  account_id: string;
  /** Only for kind "foundry": OpenAI v1 (GPT, DeepSeek, Grok, …) or Claude. */
  foundry_api: FoundryApi;
  /** Only for kind "foundry": the resource name, or its endpoint as pasted. */
  resource: string;
  /** Only for kind "foundry": deployment names as typed (saved as `models`). */
  deployments: string;
  protocol: "chat" | "responses";
  base_url: string;
  region: string;
  catalog_id: string;
  /** Loaded from the provider during a connection test, never typed in. */
  models: string[];
  enabled: boolean;
  api_key: string;
  aws_access_key_id: string;
  aws_secret_access_key: string;
};

const EMPTY: Form = {
  name: "OpenAI",
  kind: "openai",
  bedrock_api: "converse",
  account_id: "",
  foundry_api: "openai",
  resource: "",
  deployments: "",
  protocol: "chat",
  base_url: "",
  region: "",
  catalog_id: "openai",
  models: [],
  enabled: true,
  api_key: "",
  aws_access_key_id: "",
  aws_secret_access_key: "",
};

/** Exactly the fields the API accepts (it rejects unknown keys). */
function toInput(form: Form): ProviderInput {
  const converse = form.kind === "bedrock" && form.bedrock_api === "converse";
  const mantle = form.kind === "bedrock" && form.bedrock_api === "mantle";
  const foundry = form.kind === "foundry";
  return {
    name: form.name,
    kind:
      form.kind === "foundry"
        ? form.foundry_api === "claude"
          ? "anthropic"
          : "openai"
        : mantle || form.kind === "cloudflare"
          ? "openai"
          : form.kind,
    protocol: foundry && form.foundry_api === "claude" ? "chat" : form.protocol,
    base_url: converse
      ? ""
      : form.kind === "cloudflare"
        ? workersAiUrl(form.account_id)
        : foundry
          ? foundryBaseUrl(form)
          : form.base_url.trim().replace(/\/+$/, ""),
    region: form.region,
    catalog_id: form.catalog_id,
    enabled: form.enabled,
    api_key: converse ? "" : form.api_key,
    aws_access_key_id: converse ? form.aws_access_key_id : "",
    aws_secret_access_key: converse ? form.aws_secret_access_key : "",
    models: foundry ? splitDeployments(form.deployments) : form.models,
  };
}

function fromProvider(p: Provider): Form {
  const mantle = isMantle(p);
  const foundry = foundryMatch(p);
  return {
    ...EMPTY,
    name: p.name,
    kind: mantle ? "bedrock" : isWorkersAi(p) ? "cloudflare" : foundry ? "foundry" : p.kind,
    bedrock_api: mantle ? "mantle" : "converse",
    account_id: p.base_url.match(WORKERS_AI_URL)?.[1] ?? "",
    foundry_api: p.kind === "anthropic" ? "claude" : "openai",
    resource: foundry?.[1] ?? "",
    deployments: foundry ? p.models.join(", ") : "",
    protocol: p.protocol,
    base_url: p.base_url,
    region: p.region || (mantle ? (p.base_url.match(MANTLE_HOST)?.[1] ?? "") : ""),
    catalog_id: p.catalog_id,
    enabled: p.enabled,
    models: p.models,
  };
}

export function ProvidersPage() {
  const providers = useProviders();
  const [editing, setEditing] = useState<Provider | "new" | null>(null);
  const [deleting, setDeleting] = useState<Provider | null>(null);
  const remove = useDeleteProvider();
  const probe = useProbe();
  // Adding, editing, testing and deleting need providers.manage; without it the list is to read.
  const canManage = useCan("providers.manage");
  // Several rows can test at once; one mutation runs them all.
  const [testing, setTesting] = useState<ReadonlySet<string>>(new Set());
  const { mutateAsync } = probe;
  const test = useCallback(
    (p: Provider) => {
      setTesting((ids) => new Set(ids).add(p.id));
      void mutateAsync({ ...toInput(fromProvider(p)), provider_id: p.id })
        .catch(() => undefined)
        .finally(() => setTesting((ids) => new Set([...ids].filter((id) => id !== p.id))));
    },
    [mutateAsync],
  );
  // A new provider, or one whose endpoint changed (the API clears its last test), tests
  // itself once: that also loads its model list.
  const autoTested = useRef(new Set<string>());
  useEffect(() => {
    if (!canManage) return;
    for (const p of providers.data ?? []) {
      if (!p.enabled || p.last_test_ok !== null || autoTested.current.has(p.id)) continue;
      autoTested.current.add(p.id);
      test(p);
    }
  }, [providers.data, test, canManage]);

  const pager = usePager("providers");
  const total = providers.data?.length ?? 0;
  const rows = pageRows(providers.data, pager);

  return (
    <>
      <PageHeader
        title="Providers"
        description="Manage connections to your AI model providers."
        actions={
          canManage && (
            <Button size="sm" onClick={() => setEditing("new")}>
              <Plus /> Add provider
            </Button>
          )
        }
      />
      {providers.isPending ? (
        <PanelSkeleton rows={2} />
      ) : (
        <Panel
          bodyClassName="overflow-hidden"
          footer={total > pager.pageSize || pager.page > 1 ? <TablePager label="Providers pages" pager={pager} total={total} /> : null}
        >
          {providers.isError && !providers.data ? (
            <Empty
              title="Couldn’t load providers"
              action={
                <Button size="sm" variant="secondary" onClick={() => void providers.refetch()}>
                  Retry
                </Button>
              }
            />
          ) : total ? (
            <ul aria-label="Providers" className="divide-y divide-line">
              {rows?.map((p) => (
                <ProviderRow key={p.id} p={p} manage={canManage} testing={testing.has(p.id)} test={test} edit={setEditing} remove={setDeleting} />
              ))}
            </ul>
          ) : (
            <Empty
              icon={<PlugConnection />}
              title="No providers yet"
              action={
                canManage && (
                  <Button size="sm" variant="secondary" onClick={() => setEditing("new")}>
                    Add provider
                  </Button>
                )
              }
            >
              Connect a provider to start using its models.
            </Empty>
          )}
        </Panel>
      )}
      <p className="mt-3 flex items-center gap-1.5 text-xs text-muted">
        <Lock className="shrink-0" /> API keys are encrypted at rest with AES-256-GCM and never sent back to your browser.
      </p>
      {editing && <ProviderDialog provider={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        size="sm"
        open={!!deleting}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Delete ${deleting?.name ?? "provider"}?`}
        description="Code that runs prompts on it by name will fail. Call history keeps the provider name."
        confirmLabel="Delete provider"
        tone="danger"
        onConfirm={() => (deleting ? remove.mutateAsync(deleting.id) : undefined)}
      />
    </>
  );
}

const MEDIA: MediaCapability[] = ["transcribe", "speech"];

/** The audio models a provider lists beside its text ones ("1 transcribe · 1 speech"). */
function mediaSummary(p: Provider): string {
  const listed = MEDIA.filter((cap) => p.media_support[cap] === null && p.media_models[cap].length);
  return listed.map((cap) => `${p.media_models[cap].length} ${cap}`).join(" · ");
}

function ProviderRow({
  p,
  manage,
  testing,
  test,
  edit,
  remove,
}: {
  p: Provider;
  /** Whether the signed-in role may edit, test and delete it. */
  manage: boolean;
  testing: boolean;
  test: (p: Provider) => void;
  edit: (p: Provider) => void;
  remove: (p: Provider) => void;
}) {
  // Escape makes the browser treat PUI's focus restoration as keyboard navigation.
  // Suppress the ring only for the first focus after a pointer activation.
  const pointerReturn = useRef(false);
  const [quietFocus, setQuietFocus] = useState(false);
  const endpoint = p.base_url.replace(/^https?:\/\//, "") || p.region || DEFAULT_ENDPOINT[p.kind];
  const api =
    p.kind === "openai"
      ? p.protocol === "responses"
        ? "Responses API"
        : "Chat Completions"
      : { anthropic: "Messages API", google: "Gemini API", bedrock: "Converse" }[p.kind];
  const failed = p.last_test_ok === false && !testing;
  const status = testing ? "Testing…" : !p.enabled ? "Disabled" : failed ? "Failed" : p.last_test_ok ? "Connected" : "Not tested";
  const tone = testing ? "info" : !p.enabled ? "neutral" : failed ? "danger" : p.last_test_ok ? "ok" : "neutral";
  const key = p.secret_configured ? p.secret_hint : p.kind === "bedrock" ? "AWS credential chain" : "No key";
  return (
    <li className="relative flex items-start gap-2 px-4 py-4 hover:bg-surface-2">
      <div className={cn("flex min-w-0 flex-1 gap-3", !p.enabled && "text-muted")}>
        <span className="grid size-9 shrink-0 place-items-center rounded-(--control-r) bg-surface-2">
          {createElement(providerMark(p), { className: "size-6" })}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            {manage ? (
              <button
                type="button"
                onClick={(event) => {
                  pointerReturn.current = event.detail > 0 && document.activeElement === event.currentTarget;
                  edit(p);
                }}
                onFocus={() => {
                  setQuietFocus(pointerReturn.current);
                  pointerReturn.current = false;
                }}
                onBlur={() => setQuietFocus(false)}
                onKeyDown={() => setQuietFocus(false)}
                className={cn(
                  "min-w-0 cursor-pointer truncate rounded-(--control-r-sm) text-left text-sm font-semibold after:absolute after:inset-0",
                  quietFocus
                    ? "outline-none"
                    : "focus-visible:outline-(length:--pui-focus-outline-width) focus-visible:outline-(--pui-focus-outline) focus-visible:outline-offset-(--pui-focus-outline-offset)",
                )}
              >
                {p.name}
              </button>
            ) : (
              <span className="min-w-0 truncate text-sm font-semibold">{p.name}</span>
            )}
            <Tooltip content={p.last_tested_at ? `Last checked ${ago(p.last_tested_at)}` : "No previous check"}>
              <span className="relative flex items-center gap-2 text-xs text-muted" tabIndex={0}>
                <Chip tone={tone}>
                  <Dot tone={tone} pulse={testing} />
                  {status}
                </Chip>
                {p.enabled && !testing && p.last_test_ms !== null && <span className="tabular-nums">{p.last_test_ms.toLocaleString()} ms</span>}
              </span>
            </Tooltip>
          </div>
          <div className="truncate text-xs text-muted">{endpoint}</div>
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
            <span className="font-medium">
              {p.models.length} {p.models.length === 1 ? "model" : "models"}
            </span>
            {mediaSummary(p) && <span>· {mediaSummary(p)}</span>}
            <span>· {api}</span>
            <span>
              · <span className="mono">{key}</span>
            </span>
          </div>
          {failed && p.enabled && (
            <div className="mt-2 flex items-center gap-2 text-xs text-danger-ink">
              <span className="line-clamp-2 break-all">{p.last_test_message || "Connection failed"}</span>
              {manage && (
                <Button size="xs" className="relative" variant="secondary" onClick={() => test(p)}>
                  Retry
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
      {manage && (
        <div className="relative">
          <DropdownMenu
            trigger={
              <IconButton size="xs" variant="ghost" aria-label={`${p.name} actions`}>
                <Ellipsis />
              </IconButton>
            }
            items={[
              { label: "Edit connection", onSelect: () => edit(p) },
              { label: isFoundry(p) ? "Test key" : "Refresh models", disabled: testing, onSelect: () => test(p) },
              { label: "Delete", destructive: true, separatorBefore: true, onSelect: () => remove(p) },
            ]}
          />
        </div>
      )}
    </li>
  );
}

function ProviderPicker({ choose }: { choose: (preset: Preset) => void }) {
  const [query, setQuery] = useState("");
  const matches = (preset: Preset) => `${preset.label} ${preset.description}`.toLowerCase().includes(query.trim().toLowerCase());
  const choices = PRESETS.filter(matches);
  return (
    <div className="space-y-4 pt-1">
      <SearchField size="sm" label="Search providers" hideLabel placeholder="Search providers" value={query} onValueChange={setQuery} />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(12rem,100%),1fr))] gap-2">
        {choices.map((preset) => {
          const Mark = MODEL_MARKS[preset.mark];
          return (
            <Button key={preset.id} size="sm" variant="secondary" onClick={() => choose(preset)}>
              <Mark className="size-4 shrink-0" />
              {preset.label}
            </Button>
          );
        })}
      </div>
      {matches(CUSTOM) ? (
        <div className="border-t border-line pt-3">
          <Button size="sm" variant="ghost" onClick={() => choose(CUSTOM)}>
            <PlugConnection /> OpenAI-compatible endpoint
          </Button>
        </div>
      ) : (
        !choices.length && <p className="text-center text-muted">No matching providers</p>
      )}
    </div>
  );
}

function ModelList({ models }: { models: string[] }) {
  const [query, setQuery] = useState("");
  const matches = models.filter((m) => m.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <div className="space-y-2">
      <SearchField size="sm" label="Search models" hideLabel placeholder="Search models" value={query} onValueChange={setQuery} />
      <ScrollArea className="max-h-32 rounded-(--control-r) bg-surface-2">
        <ul className="mono divide-y divide-line px-3 text-xs">
          {matches.map((m) => (
            <li className="break-all py-2" key={m}>
              {m}
            </li>
          ))}
          {!matches.length && <li className="py-2 text-muted">No matching models</li>}
        </ul>
      </ScrollArea>
    </div>
  );
}

function ProviderDialog({ provider, onClose }: { provider: Provider | null; onClose: () => void }) {
  const [open, setOpen] = useState(true);
  const [form, setForm] = useState<Form>(provider ? fromProvider(provider) : EMPTY);
  const save = useSaveProvider();
  const probe = useProbe();
  const input = toInput(form);
  const [preset, setPreset] = useState<Preset | null>(null);
  const custom = preset === CUSTOM;
  const missingUrl = custom && !input.base_url;
  const visibleUrl = custom || !!provider?.base_url;
  const choose = (next: Preset) => {
    setPreset(next);
    setForm({ ...EMPTY, ...next.form, name: next.label });
  };
  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    if (key !== "name" && key !== "enabled" && key !== "catalog_id") probe.reset();
    setForm((f) => ({ ...f, [key]: value, ...(key === "base_url" || key === "account_id" ? { models: [] } : {}) }));
  };
  const loadModels = () =>
    probe.mutate(
      { ...input, provider_id: provider?.id },
      { onSuccess: (result) => result.ok && setForm((f) => ({ ...f, models: result.models ?? [] })) },
    );
  const mantle = form.kind === "bedrock" && form.bedrock_api === "mantle";
  const foundry = form.kind === "foundry";
  const setBedrockApi = (api: BedrockApi) =>
    setForm((f) => ({
      ...f,
      bedrock_api: api,
      base_url: api === "mantle" ? (MANTLE_HOST.test(f.base_url) ? f.base_url : mantleUrl(f.region)) : "",
      protocol: "chat",
      models: [],
    }));
  const setRegion = (region: string) =>
    setForm((f) => ({
      ...f,
      region,
      models: [],
      // Mantle's URL carries the region; keep the two in step.
      base_url: f.bedrock_api === "mantle" ? f.base_url.replace(MANTLE_HOST, `https://bedrock-mantle.${region}.api.aws`) : f.base_url,
    }));
  const close = () => {
    setOpen(false);
    setTimeout(onClose, 200);
  };
  // The API sends a stored key only to the endpoint it was saved for.
  const endpointChanged = !!provider && (input.kind !== provider.kind || input.base_url !== provider.base_url);
  const keepHint = provider?.secret_configured
    ? endpointChanged
      ? "Re-enter the key — a stored key is only sent to the URL it was saved for"
      : `Leave blank to keep ${provider.secret_hint}`
    : undefined;
  const reveal = { showPassword: "Show key", hidePassword: "Hide key" };
  const protocols = (chat: string) => [
    { value: "chat" as const, label: chat },
    { value: "responses" as const, label: "Responses" },
  ];

  const baseUrl = (
    <Input
      label="Base URL"
      size="sm"
      className="mono"
      value={form.base_url}
      placeholder={custom ? "https://example.com/v1" : `https://${DEFAULT_ENDPOINT[form.kind === "anthropic" ? "anthropic" : "openai"]}`}
      onChange={(e) => set("base_url", e.target.value)}
    />
  );
  const picking = !provider && !preset;
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent
        title={provider ? `Edit ${provider.name}` : preset ? `Connect ${preset.label}` : "Add provider"}
        description={picking ? "Choose a provider to connect." : "Your API server tests the connection without spending tokens."}
        width="32rem"
        footer={
          picking ? undefined : (
            <>
              <div className="mr-auto">
                <Switch size="sm" label="Enabled" checked={form.enabled} onCheckedChange={(v) => set("enabled", v)} />
              </div>
              <Button size="sm" variant="secondary" onClick={close}>
                Cancel
              </Button>
              <Button
                size="sm"
                disabled={missingUrl || probe.isPending || !form.name.trim()}
                loading={save.isPending}
                onClick={() => save.mutate({ ...input, id: provider?.id, revision: provider?.revision }, { onSuccess: close })}
              >
                {provider ? "Save" : "Add provider"}
              </Button>
            </>
          )
        }
      >
        {picking ? (
          <ProviderPicker choose={choose} />
        ) : (
          <div className="space-y-4 pt-1">
            {!provider && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  probe.reset();
                  setPreset(null);
                  setForm(EMPTY);
                }}
              >
                <ArrowLeft /> Change provider
              </Button>
            )}
            <Input label="Name" size="sm" value={form.name} onChange={(e) => set("name", e.target.value)} />
            <div className="grid grid-cols-2 gap-x-3 gap-y-4 items-start">
              {visibleUrl && (form.kind === "openai" || form.kind === "anthropic") && <div className="col-span-2">{baseUrl}</div>}
              {form.kind === "cloudflare" && (
                <>
                  <Input
                    label="Account ID"
                    size="sm"
                    description="Dashboard → Workers AI → REST API"
                    className="mono"
                    value={form.account_id}
                    placeholder="32 hex characters"
                    onChange={(e) => set("account_id", e.target.value.trim())}
                  />
                  <Field label="Protocol" hint="Responses: gpt-oss models only">
                    <SegmentedControl size="sm" value={form.protocol} onValueChange={(v) => set("protocol", v)} options={protocols("Chat")} />
                  </Field>
                </>
              )}
              {foundry && (
                <>
                  <Field label="API" hint="OpenAI v1 serves GPT, DeepSeek, Grok and other Foundry Models" className="col-span-2">
                    <SegmentedControl
                      size="sm"
                      value={form.foundry_api}
                      onValueChange={(api) => set("foundry_api", api)}
                      options={[
                        { value: "openai", label: "OpenAI v1" },
                        { value: "claude", label: "Claude" },
                      ]}
                    />
                  </Field>
                  <div className={cn(form.foundry_api === "claude" && "col-span-2")}>
                    <Input
                      label="Resource"
                      size="sm"
                      description="Paste the endpoint or type the name"
                      className="mono"
                      value={form.resource}
                      placeholder="my-foundry-resource"
                      onChange={(e) => set("resource", e.target.value)}
                    />
                  </div>
                  {form.foundry_api === "openai" && (
                    <Field label="Protocol">
                      <SegmentedControl size="sm" value={form.protocol} onValueChange={(v) => set("protocol", v)} options={protocols("Chat")} />
                    </Field>
                  )}
                  {form.resource.trim() && <div className="mono col-span-2 -mt-1 truncate text-xs text-muted">{input.base_url}</div>}
                </>
              )}
              {form.kind === "bedrock" && (
                <Field label="API" className="col-span-2">
                  <SegmentedControl
                    size="sm"
                    value={form.bedrock_api}
                    onValueChange={(api) => {
                      probe.reset();
                      setBedrockApi(api);
                    }}
                    options={[
                      { value: "converse", label: "Converse" },
                      { value: "mantle", label: "Mantle · OpenAI-compatible" },
                    ]}
                  />
                </Field>
              )}
              {mantle ? (
                <>
                  <Input
                    label="Region"
                    size="sm"
                    className="mono"
                    value={form.region}
                    onChange={(e) => {
                      probe.reset();
                      setRegion(e.target.value);
                    }}
                  />
                  <Field label="Protocol">
                    <SegmentedControl size="sm" value={form.protocol} onValueChange={(v) => set("protocol", v)} options={protocols("Chat")} />
                  </Field>
                  <div className="col-span-2">
                    <Input
                      label="Base URL"
                      size="sm"
                      description="Follows the region"
                      className="mono"
                      value={form.base_url}
                      onChange={(e) => set("base_url", e.target.value)}
                    />
                  </div>
                  <div className="col-span-2">
                    <PasswordField
                      label="Bedrock API key"
                      size="sm"
                      messages={reveal}
                      description={keepHint ?? "Bedrock console → API keys"}
                      autoComplete="off"
                      className="mono"
                      value={form.api_key}
                      placeholder={provider?.secret_configured ? "••••••••" : "ABSK…"}
                      onChange={(e) => set("api_key", e.target.value)}
                    />
                  </div>
                </>
              ) : form.kind === "bedrock" ? (
                <>
                  <Input
                    label="Region"
                    size="sm"
                    className="mono"
                    value={form.region}
                    onChange={(e) => {
                      probe.reset();
                      setRegion(e.target.value);
                    }}
                  />
                  <div />
                  <Input
                    label="Access key id"
                    size="sm"
                    description={keepHint ?? "Blank = default AWS credential chain"}
                    className="mono"
                    value={form.aws_access_key_id}
                    onChange={(e) => set("aws_access_key_id", e.target.value)}
                  />
                  <PasswordField
                    label="Secret access key"
                    size="sm"
                    messages={reveal}
                    autoComplete="off"
                    className="mono"
                    value={form.aws_secret_access_key}
                    onChange={(e) => set("aws_secret_access_key", e.target.value)}
                  />
                </>
              ) : (
                <div className="col-span-2">
                  <PasswordField
                    label={form.kind === "cloudflare" ? "API token" : "API key"}
                    size="sm"
                    messages={reveal}
                    description={
                      keepHint ??
                      (form.kind === "cloudflare" ? "Permissions: Workers AI Read + Edit" : foundry ? "Resource → Keys and Endpoint" : undefined)
                    }
                    autoComplete="off"
                    className="mono"
                    value={form.api_key}
                    placeholder={
                      provider?.secret_configured
                        ? "••••••••"
                        : form.kind === "cloudflare"
                          ? "Workers AI token"
                          : foundry
                            ? "Key 1 or Key 2"
                            : "sk-…"
                    }
                    onChange={(e) => set("api_key", e.target.value)}
                  />
                </div>
              )}
            </div>

            <Disclosure title="Advanced settings">
              <div className="space-y-4 py-2">
                {!visibleUrl && (form.kind === "openai" || form.kind === "anthropic") && baseUrl}
                {form.kind === "openai" && (
                  <Field label="API">
                    <SegmentedControl
                      size="sm"
                      value={form.protocol}
                      onValueChange={(v) => set("protocol", v)}
                      options={protocols("Chat Completions")}
                    />
                  </Field>
                )}
                <Select
                  label="Pricing catalog"
                  size="sm"
                  value={form.catalog_id}
                  onValueChange={(v) => set("catalog_id", v)}
                  options={CATALOGS}
                />
              </div>
            </Disclosure>
            <section className="space-y-3" aria-labelledby="provider-models">
              <div className="flex items-center justify-between gap-3">
                <h3 id="provider-models" className="font-medium">
                  {foundry ? "Deployments" : "Models"}
                  {!foundry && form.models.length > 0 && <span className="ml-1.5 font-normal text-muted">{form.models.length}</span>}
                </h3>
                <Button size="sm" variant="secondary" disabled={missingUrl} loading={probe.isPending} onClick={loadModels}>
                  <PlugConnection /> {probe.isError || probe.data?.ok === false ? "Retry" : foundry ? "Test key" : "Test connection"}
                </Button>
              </div>
              {probe.data && (
                <div
                  role="status"
                  className={cn(
                    "fade-up rounded-(--control-r) px-3 py-2 text-xs",
                    probe.data.ok ? "bg-ok-soft text-ok-ink" : "bg-danger-soft text-danger-ink",
                  )}
                >
                  {probe.data.message}
                </div>
              )}
              {probe.isError && (
                <p role="alert" className="text-xs text-danger-ink">
                  {probe.error.message}
                </p>
              )}
              {foundry ? (
                <Input
                  label="Deployments"
                  hideLabel
                  size="sm"
                  description="Deployment names, comma-separated: Foundry can't list them for an API key"
                  className="mono"
                  value={form.deployments}
                  placeholder={form.foundry_api === "claude" ? "claude-sonnet-5-5" : "gpt-5.4-mini, DeepSeek-V3.1"}
                  onChange={(e) => set("deployments", e.target.value)}
                />
              ) : form.models.length ? (
                <ModelList models={form.models} />
              ) : (
                !probe.data && !probe.isError && <p className="text-xs text-muted">Test the connection to load available models.</p>
              )}
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
