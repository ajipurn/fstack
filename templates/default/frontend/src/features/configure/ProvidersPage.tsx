import { Ellipsis, PlugConnection, Plus } from "@gravity-ui/icons";
import { Button, IconButton } from "pui/button";
import { ConfirmDialog, Dialog, DialogContent } from "pui/dialog";
import { DropdownMenu } from "pui/dropdown-menu";
import { Input } from "pui/input";
import { PasswordField } from "pui/password-field";
import { SegmentedControl } from "pui/segmented-control";
import { Select } from "pui/select";
import { DataTable, type DataTableColumn } from "pui/sortable-data-table";
import { Switch } from "pui/switch";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ago } from "../../lib/format";
import { useDeleteProvider, useProbe, useProviders, useSaveProvider, type ProviderInput } from "../../lib/hooks";
import type { MediaCapability, Provider, ProviderKind } from "../../lib/types";
import { Chip, cn, Dot, Empty, Field, PageHeader, Panel, ScrollArea, TablePager, useLocalTable } from "../../ui";

const KIND_LABEL: Record<ProviderKind, string> = {
  openai: "OpenAI-compatible",
  anthropic: "Anthropic",
  bedrock: "Amazon Bedrock",
  google: "Google Gemini",
};

// Bedrock Mantle is Bedrock's OpenAI-compatible endpoint (Bedrock API key, Chat
// Completions or Responses). It is stored as an "openai" provider pointed at
// bedrock-mantle.<region>.api.aws and shown here as a Bedrock API option.
const MANTLE_HOST = /^https:\/\/bedrock-mantle\.([a-z0-9-]+)\.api\.aws(?=\/|$)/;
const mantleUrl = (region: string) => `https://bedrock-mantle.${region || "us-east-1"}.api.aws/v1`;
const isMantle = (p: { kind: ProviderKind; base_url: string }) => p.kind === "openai" && MANTLE_HOST.test(p.base_url);

// Cloudflare Workers AI is OpenAI-compatible at a URL that carries the account id.
// It is stored as an "openai" provider and edited here by account id.
const WORKERS_AI_URL = /^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/([0-9a-f]{32})\/ai\/v1$/i;
const workersAiUrl = (account: string) => `https://api.cloudflare.com/client/v4/accounts/${account.trim()}/ai/v1`;
const isWorkersAi = (p: { kind: ProviderKind; base_url: string }) => p.kind === "openai" && WORKERS_AI_URL.test(p.base_url);

// Microsoft Foundry serves a resource's GPT and Foundry Models (DeepSeek, Grok, …) on its
// OpenAI v1 endpoint and Claude on its Anthropic endpoint: stored as "openai" and
// "anthropic" providers at those URLs. Models are deployment names, typed in: an API
// key can't list a resource's deployments.
const FOUNDRY_OPENAI_URL = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)\.(?:openai\.azure\.com|services\.ai\.azure\.com)\/openai\/v1$/i;
const FOUNDRY_CLAUDE_URL = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)\.services\.ai\.azure\.com\/anthropic$/i;
const foundryUrl = (api: FoundryApi, resource: string) =>
  api === "claude" ? `https://${resource}.services.ai.azure.com/anthropic` : `https://${resource}.openai.azure.com/openai/v1`;
const foundryMatch = (p: { kind: ProviderKind; base_url: string }) =>
  p.kind === "openai" ? p.base_url.match(FOUNDRY_OPENAI_URL) : p.kind === "anthropic" ? p.base_url.match(FOUNDRY_CLAUDE_URL) : null;
const isFoundry = (p: { kind: ProviderKind; base_url: string }) => !!foundryMatch(p);
/** A resource name, or the subdomain of a pasted endpoint (portal → Keys and Endpoint). */
const resourceName = (value: string) =>
  (value.trim().match(/^(?:https?:\/\/)?([a-z0-9-]+)\.(?:openai|services\.ai|cognitiveservices)\.azure\.com/i)?.[1] ?? value.trim()).toLowerCase();
const splitDeployments = (value: string) => [...new Set(value.split(/[\s,]+/).filter(Boolean))];
/** The saved URL while it still names this API and resource, else the documented one.
 *  A blank resource gets a placeholder the API rejects with the expected URL. */
function foundryBaseUrl(form: Form) {
  const resource = resourceName(form.resource) || "<resource>";
  const saved = foundryMatch({ kind: form.foundry_api === "claude" ? "anthropic" : "openai", base_url: form.base_url });
  return saved?.[1]?.toLowerCase() === resource ? form.base_url : foundryUrl(form.foundry_api, resource);
}

type Preset = { id: string; label: string; description: string; form: Partial<Form> };
// `label` is also the new provider's name, which code runs prompts on it by.
const PRESETS: Preset[] = [
  { id: "openai", label: "OpenAI", description: "api.openai.com, or any OpenAI-compatible endpoint", form: { kind: "openai", base_url: "", catalog_id: "openai" } },
  { id: "anthropic", label: "Anthropic", description: "api.anthropic.com, or a compatible endpoint", form: { kind: "anthropic", base_url: "", catalog_id: "anthropic" } },
  { id: "bedrock", label: "Bedrock", description: "Amazon Bedrock: Converse, or Mantle with an API key", form: { kind: "bedrock", region: "us-east-1", catalog_id: "amazon-bedrock" } },
  { id: "google", label: "Gemini", description: "Google's Gemini API", form: { kind: "google", catalog_id: "google" } },
  { id: "workers-ai", label: "Workers AI", description: "Cloudflare Workers AI: an account and an API token", form: { kind: "cloudflare", catalog_id: "cloudflare-workers-ai" } },
  { id: "foundry", label: "Microsoft Foundry", description: "A resource's OpenAI v1 or Claude endpoint", form: { kind: "foundry", foundry_api: "openai", catalog_id: "azure" } },
];
const PRESET_OF: Record<Form["kind"], string> = {
  openai: "openai",
  anthropic: "anthropic",
  bedrock: "bedrock",
  google: "google",
  cloudflare: "workers-ai",
  foundry: "foundry",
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
  /** Loaded from the provider ("Load models"), never typed in. */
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
    kind: form.kind === "foundry" ? (form.foundry_api === "claude" ? "anthropic" : "openai") : mantle || form.kind === "cloudflare" ? "openai" : form.kind,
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
    for (const p of providers.data ?? []) {
      if (!p.enabled || p.last_test_ok !== null || autoTested.current.has(p.id)) continue;
      autoTested.current.add(p.id);
      test(p);
    }
  }, [providers.data, test]);

  const columns = useMemo(() => providerColumns({ testing, test, edit: setEditing, remove: setDeleting }), [testing, test]);
  const list = useLocalTable(providers.data, columns, "providers");

  return (
    <>
      <PageHeader
        title="Providers"
        description="Connections to model APIs. Keys are encrypted at rest (AES-256-GCM) and never sent back to the browser."
        actions={
          <Button size="sm" onClick={() => setEditing("new")}>
            <Plus /> Add provider
          </Button>
        }
      />
      <Panel footer={<TablePager label="Providers pages" pager={list.pager} total={list.total} />}>
        <DataTable
          aria-label="Providers"
          {...list.table}
          loading={providers.isPending}
          rowLabel={(p) => p.name}
          onRowAction={setEditing}
          empty={
            <Empty
              icon={<PlugConnection />}
              title="No providers yet"
              action={
                <Button size="sm" variant="secondary" onClick={() => setEditing("new")}>
                  Add provider
                </Button>
              }
            >
              Connect OpenAI, Anthropic, Bedrock, Gemini, Cloudflare Workers AI or Microsoft Foundry.
            </Empty>
          }
        />
      </Panel>
      {editing && <ProviderDialog provider={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog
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

/** What a provider is: its kind, or the service an OpenAI- or Anthropic-style one points at. */
function kindLabel(p: Provider): string {
  if (isMantle(p)) return "Amazon Bedrock · Mantle";
  if (isWorkersAi(p)) return "Cloudflare Workers AI";
  if (isFoundry(p)) return `Microsoft Foundry${p.kind === "anthropic" ? " · Claude" : ""}`;
  return KIND_LABEL[p.kind];
}

const MEDIA: MediaCapability[] = ["transcribe", "speech"];

/** The audio models a provider lists beside its text ones ("1 transcribe · 1 speech"). */
function mediaSummary(p: Provider): string {
  const listed = MEDIA.filter((cap) => p.media_support[cap] === null && p.media_models[cap].length);
  return listed.map((cap) => `${p.media_models[cap].length} ${cap}`).join(" · ");
}

function providerColumns({
  testing,
  test,
  edit,
  remove,
}: {
  testing: ReadonlySet<string>;
  test: (p: Provider) => void;
  edit: (p: Provider) => void;
  remove: (p: Provider) => void;
}): DataTableColumn<Provider>[] {
  return [
    {
      key: "name",
      header: "Provider",
      className: "max-w-[20rem]",
      sortValue: (p) => p.name,
      cell: (p) => (
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className={cn("truncate font-medium", !p.enabled && "text-muted")}>{p.name}</span>
            {!p.enabled && <Chip>disabled</Chip>}
          </div>
          <div className="truncate text-xs text-muted">
            {kindLabel(p)}
            {p.kind === "openai" && p.protocol === "responses" && " · Responses API"}
            {` · prices from ${p.catalog_id || "best match"}`}
          </div>
        </div>
      ),
    },
    {
      key: "endpoint",
      header: "Endpoint",
      className: "max-w-[18rem]",
      sortValue: (p) => p.base_url || p.region,
      cell: (p) => (
        <span className="mono block truncate text-xs text-ink-2">{p.base_url || (p.region ? `${p.region} (AWS)` : "default")}</span>
      ),
    },
    {
      key: "models",
      header: "Models",
      numeric: true,
      sortValue: (p) => p.models.length,
      cell: (p) => (
        <div>
          <div>{p.models.length}</div>
          {mediaSummary(p) && <div className="whitespace-nowrap text-xs text-muted">{mediaSummary(p)}</div>}
        </div>
      ),
    },
    {
      key: "key",
      header: "Key",
      className: "whitespace-nowrap",
      cell: (p) =>
        p.secret_configured ? (
          <span className="mono text-xs text-ink-2">{p.secret_hint}</span>
        ) : (
          <span className="text-xs text-muted">{p.kind === "bedrock" ? "AWS credential chain" : "None"}</span>
        ),
    },
    {
      key: "status",
      header: "Status",
      className: "whitespace-nowrap",
      sortValue: (p) => p.last_tested_at,
      cell: (p) =>
        testing.has(p.id) ? (
          <span className="flex items-center gap-1.5 text-xs">
            <Dot tone="info" pulse /> Testing…
          </span>
        ) : p.last_test_ok === null ? (
          <span className="flex items-center gap-1.5 text-xs text-muted">
            <Dot /> Not tested
          </span>
        ) : (
          <div className="text-xs">
            <span className="flex items-center gap-1.5">
              <Dot tone={p.last_test_ok ? "ok" : "danger"} />
              {p.last_test_ok ? `Connected · ${p.last_test_ms}ms` : "Failed"}
            </span>
            <span className="text-muted">{ago(p.last_tested_at)}</span>
          </div>
        ),
    },
    {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      className: "col-action",
      // Its button's width, never resized: a fixed-layout table would otherwise share space out to it.
      width: 44,
      minWidth: 44,
      resizable: false,
      cell: (p) => (
        <DropdownMenu
          trigger={
            <IconButton size="xs" variant="ghost" aria-label={`${p.name} actions`}>
              <Ellipsis />
            </IconButton>
          }
          items={[
            { label: "Edit connection", onSelect: () => edit(p) },
            { label: isFoundry(p) ? "Test key" : "Test & load models", disabled: testing.has(p.id), onSelect: () => test(p) },
            { label: "Delete", destructive: true, separatorBefore: true, onSelect: () => remove(p) },
          ]}
        />
      ),
    },
  ];
}

function ProviderDialog({ provider, onClose }: { provider: Provider | null; onClose: () => void }) {
  const [open, setOpen] = useState(true);
  const [form, setForm] = useState<Form>(provider ? fromProvider(provider) : EMPTY);
  const save = useSaveProvider();
  const probe = useProbe();
  const input = toInput(form);
  // A loaded model list belongs to the endpoint it came from.
  const set = <K extends keyof Form>(key: K, value: Form[K]) =>
    setForm((f) => ({ ...f, [key]: value, ...(key === "base_url" || key === "account_id" ? { models: [] } : {}) }));
  const choose = (id: string) => {
    const preset = PRESETS.find((p) => p.id === id);
    if (preset) setForm({ ...EMPTY, ...preset.form, name: preset.label } as Form);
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

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent
        title={provider ? `Edit ${provider.name}` : "Add provider"}
        description="Credentials are tested from the API server, not your browser."
        width="34rem"
        footer={
          <>
            <div className="mr-auto">
              <Switch size="sm" label="Enabled" checked={form.enabled} onCheckedChange={(v) => set("enabled", v)} />
            </div>
            <Button size="sm" variant="secondary" onClick={close}>
              Cancel
            </Button>
            <Button
              size="sm"
              loading={save.isPending}
              onClick={() => save.mutate({ ...input, id: provider?.id, revision: provider?.revision }, { onSuccess: close })}
            >
              {provider ? "Save" : "Add provider"}
            </Button>
          </>
        }
      >
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-x-3 gap-y-4 items-start">
            <Select
              label="Provider"
              size="sm"
              disabled={!!provider}
              value={PRESET_OF[form.kind]}
              onValueChange={choose}
              options={PRESETS.map(({ id, label, description }) => ({ value: id, label, description }))}
            />
            <Input label="Name" size="sm" description="Code runs prompts on it by this" value={form.name} onChange={(e) => set("name", e.target.value)} />
            {form.kind === "openai" && (
              <>
                <div className="col-span-2">
                  <Input
                    label="Base URL"
                    size="sm"
                    description="Blank = api.openai.com"
                    className="mono"
                    value={form.base_url}
                    placeholder="https://api.openai.com/v1"
                    onChange={(e) => set("base_url", e.target.value)}
                  />
                </div>
                <Field label="API" className="col-span-2">
                  <SegmentedControl size="sm" value={form.protocol} onValueChange={(v) => set("protocol", v)} options={protocols("Chat Completions")} />
                </Field>
              </>
            )}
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
            {form.kind === "anthropic" && (
              <div className="col-span-2">
                <Input
                  label="Base URL"
                  size="sm"
                  description="Blank = api.anthropic.com"
                  className="mono"
                  value={form.base_url}
                  onChange={(e) => set("base_url", e.target.value)}
                />
              </div>
            )}
            {form.kind === "bedrock" && (
              <Field label="API" className="col-span-2">
                <SegmentedControl
                  size="sm"
                  value={form.bedrock_api}
                  onValueChange={(api) => setBedrockApi(api)}
                  options={[
                    { value: "converse", label: "Converse" },
                    { value: "mantle", label: "Mantle · OpenAI-compatible" },
                  ]}
                />
              </Field>
            )}
            {mantle ? (
              <>
                <Input label="Region" size="sm" className="mono" value={form.region} onChange={(e) => setRegion(e.target.value)} />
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
                <Input label="Region" size="sm" className="mono" value={form.region} onChange={(e) => setRegion(e.target.value)} />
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
                  description={keepHint ?? (form.kind === "cloudflare" ? "Permissions: Workers AI Read + Edit" : foundry ? "Resource → Keys and Endpoint" : undefined)}
                  autoComplete="off"
                  className="mono"
                  value={form.api_key}
                  placeholder={provider?.secret_configured ? "••••••••" : form.kind === "cloudflare" ? "Workers AI token" : foundry ? "Key 1 or Key 2" : "sk-…"}
                  onChange={(e) => set("api_key", e.target.value)}
                />
              </div>
            )}
          </div>

          <section className="space-y-2" aria-labelledby="provider-models">
            <div className="flex items-center justify-between gap-3">
              <h3 id="provider-models" className="label !mb-0">
                {foundry ? "Deployments" : "Models"}
                {!foundry && form.models.length > 0 && <span className="ml-1.5 font-normal text-muted">{form.models.length}</span>}
              </h3>
              <Button size="sm" variant="secondary" loading={probe.isPending} onClick={loadModels}>
                <PlugConnection /> {foundry ? "Test key" : "Load models"}
              </Button>
            </div>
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
              <ScrollArea className="max-h-28 rounded-lg bg-surface-2 shadow-[inset_0_0_0_1px_var(--line)]">
                <div className="flex flex-wrap gap-1 p-2">
                  {form.models.map((m) => (
                    <Chip key={m} outline className="mono">
                      {m}
                    </Chip>
                  ))}
                </div>
              </ScrollArea>
            ) : (
              <div className="rounded-lg px-3 py-2.5 text-xs text-muted shadow-[inset_0_0_0_1px_var(--line)]">
                Not loaded yet. Load models asks the provider what it serves and tests the connection — no tokens spent.
              </div>
            )}
            {probe.data && (
              <div className={cn("fade-up rounded-lg px-3 py-2 text-xs", probe.data.ok ? "bg-ok-soft text-ok-ink" : "bg-danger-soft text-danger-ink")}>
                {probe.data.message}
              </div>
            )}
          </section>

          <Select
            label="Pricing catalog"
            size="sm"
            description="The models.dev prices its calls are billed at"
            value={form.catalog_id}
            onValueChange={(v) => set("catalog_id", v)}
            options={CATALOGS}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
