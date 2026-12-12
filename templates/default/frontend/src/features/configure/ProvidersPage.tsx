import { Ellipsis, PlugConnection, Plus } from "@gravity-ui/icons";
import { Button, IconButton } from "pui/button";
import { ConfirmDialog, Dialog, DialogContent } from "pui/dialog";
import { DropdownMenu } from "pui/dropdown-menu";
import { Input } from "pui/input";
import { SegmentedControl } from "pui/segmented-control";
import { Select } from "pui/select";
import { Switch } from "pui/switch";
import { useEffect, useRef, useState } from "react";
import { ago } from "../../lib/format";
import { useDeleteProvider, useProbe, useProviders, useSaveProvider, type ProviderInput } from "../../lib/hooks";
import type { MediaCapability, Provider, ProviderKind } from "../../lib/types";
import { Chip, cn, Dot, Empty, Field, PageHeader, Panel, ScrollArea, Skeleton } from "../../ui";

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

type Preset = { id: string; label: string; form: Partial<Form> };
const PRESETS: Preset[] = [
  { id: "openai", label: "OpenAI", form: { kind: "openai", base_url: "", catalog_id: "openai" } },
  { id: "anthropic", label: "Anthropic", form: { kind: "anthropic", base_url: "", catalog_id: "anthropic" } },
  { id: "bedrock", label: "Bedrock", form: { kind: "bedrock", region: "us-east-1", catalog_id: "amazon-bedrock" } },
  { id: "google", label: "Gemini", form: { kind: "google", catalog_id: "google" } },
  { id: "workers-ai", label: "Workers AI", form: { kind: "cloudflare", catalog_id: "cloudflare-workers-ai" } },
  { id: "foundry", label: "Microsoft Foundry", form: { kind: "foundry", foundry_api: "openai", catalog_id: "azure" } },
];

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
const CARD_MODELS = 8;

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
      {providers.isPending ? (
        <Skeleton className="h-40" />
      ) : !providers.data?.length ? (
        <Panel>
          <Empty icon={<PlugConnection />} title="No providers yet" action={
              <Button size="sm" variant="secondary" onClick={() => setEditing("new")}>
                Add provider
              </Button>
            }>
            Connect OpenAI, Anthropic, Bedrock, Gemini, Cloudflare Workers AI or Microsoft Foundry.
          </Empty>
        </Panel>
      ) : (
        <div className="stagger grid grid-cols-1 gap-3 xl:grid-cols-2">
          {providers.data.map((p) => (
            <ProviderCard key={p.id} provider={p} onEdit={() => setEditing(p)} />
          ))}
        </div>
      )}
      {editing && <ProviderDialog provider={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function ProviderCard({ provider: p, onEdit }: { provider: Provider; onEdit: () => void }) {
  const probe = useProbe();
  const remove = useDeleteProvider();
  const [confirm, setConfirm] = useState(false);
  const test = () => probe.mutate({ ...toInput(fromProvider(p)), provider_id: p.id });
  // A new provider, or one whose endpoint changed (the API clears its last test),
  // tests itself once: that also loads its model list.
  const untested = p.enabled && p.last_test_ok === null;
  const autoTested = useRef(false);
  useEffect(() => {
    if (!untested || autoTested.current) return;
    autoTested.current = true;
    test();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per untested provider
  }, [untested]);
  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <span className={cn("text-sm font-semibold text-ink", !p.enabled && "text-muted")}>{p.name}</span>
          {!p.enabled && <Chip>disabled</Chip>}
        </span>
      }
      actions={
        <DropdownMenu
          trigger={
            <IconButton size="sm" variant="ghost" aria-label="Provider actions">
              <Ellipsis />
            </IconButton>
          }
          items={[
            { label: "Edit connection", onSelect: onEdit },
            { label: "Test & load models", onSelect: test },
            { label: "Delete", destructive: true, separatorBefore: true, onSelect: () => setConfirm(true) },
          ]}
        />
      }
      footer={
        <>
          <span className="flex min-w-0 items-center gap-1.5">
            {probe.isPending ? (
              <>
                <Dot tone="info" pulse /> Testing…
              </>
            ) : p.last_test_ok === null ? (
              <>
                <Dot /> Not tested
              </>
            ) : (
              <>
                <Dot tone={p.last_test_ok ? "ok" : "danger"} />
                <span className="truncate">
                  {p.last_test_ok ? `Connected · ${p.last_test_ms}ms` : "Failed"} · {ago(p.last_tested_at)}
                </span>
              </>
            )}
          </span>
          <Button size="xs" variant="ghost" loading={probe.isPending} onClick={test}>
            {isFoundry(p) ? "Test key" : "Load models"}
          </Button>
        </>
      }
      bodyClassName="p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        <span className="font-medium text-ink-2">
          {isMantle(p)
            ? "Amazon Bedrock · Mantle"
            : isWorkersAi(p)
              ? "Cloudflare Workers AI"
              : isFoundry(p)
                ? `Microsoft Foundry${p.kind === "anthropic" ? " · Claude" : ""}`
                : KIND_LABEL[p.kind]}
        </span>
        {p.kind === "openai" && p.protocol === "responses" && <span>· Responses API</span>}
        {p.region && <span>· {p.region}</span>}
        <span>· prices from {p.catalog_id || "best match"}</span>
      </div>
      {p.base_url && <div className="mono truncate text-xs text-ink-2">{p.base_url}</div>}
      <div className="flex flex-wrap gap-1">
        {p.models.slice(0, CARD_MODELS).map((m) => (
          <Chip key={m} outline className="mono">
            {m}
          </Chip>
        ))}
        {p.models.length > CARD_MODELS && <Chip>+{p.models.length - CARD_MODELS} more</Chip>}
        {!p.models.length && <span className="text-xs text-muted">{isFoundry(p) ? "No deployments entered" : "No models loaded yet"}</span>}
      </div>
      <MediaModels provider={p} />
      <div className="text-xs text-muted">
        {p.secret_configured ? (
          <>
            Key <span className="mono text-ink-2">{p.secret_hint}</span>
          </>
        ) : p.kind === "bedrock" ? (
          "Default AWS credential chain"
        ) : (
          "No key"
        )}
      </div>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`Delete ${p.name}?`}
        description="Code that runs prompts on it by name will fail. Call history keeps the provider name."
        confirmLabel="Delete provider"
        tone="danger"
        onConfirm={() => remove.mutateAsync(p.id)}
      />
    </Panel>
  );
}

function ProviderDialog({ provider, onClose }: { provider: Provider | null; onClose: () => void }) {
  const [open, setOpen] = useState(true);
  const [preset, setPreset] = useState(provider ? "" : "openai");
  const [form, setForm] = useState<Form>(
    provider ? fromProvider(provider) : EMPTY,
  );
  const save = useSaveProvider();
  const probe = useProbe();
  const input = toInput(form);
  // A loaded model list belongs to the endpoint it came from.
  const set = <K extends keyof Form>(key: K, value: Form[K]) =>
    setForm((f) => ({ ...f, [key]: value, ...(key === "base_url" || key === "account_id" ? { models: [] } : {}) }));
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

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent
        title={provider ? `Edit ${provider.name}` : "Add provider"}
        description="Credentials are tested from the API server, not your browser."
        width="34rem"
        footer={
          <>
            <Button size="sm" variant="secondary" className="mr-auto" loading={probe.isPending} onClick={loadModels}>
              {foundry ? "Test key" : "Load models"}
            </Button>
            <Button size="sm" variant="secondary" onClick={close}>
              Cancel
            </Button>
            <Button size="sm"
              loading={save.isPending}
              onClick={() => save.mutate({ ...input, id: provider?.id, revision: provider?.revision }, { onSuccess: close })}
            >
              {provider ? "Save" : "Add provider"}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {!provider && (
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map((p) => (
                <Button
                  key={p.id}
                  size="sm"
                  variant={preset === p.id ? "secondary" : "ghost"}
                  aria-pressed={preset === p.id}
                  onClick={() => {
                    setPreset(p.id);
                    setForm({ ...EMPTY, ...p.form, name: p.label } as Form);
                  }}
                >
                  {p.label}
                </Button>
              ))}
            </div>
          )}
          <div className="grid grid-cols-2 gap-x-3 gap-y-4 items-start">
            <Input label="Name" value={form.name} onChange={(e) => set("name", e.target.value)} />
            <Select
              label="Pricing catalog"
              description="models.dev prices"
              value={form.catalog_id}
              onValueChange={(v) => set("catalog_id", v)}
              options={CATALOGS}
            />
            {form.kind === "openai" && (
              <>
                <div className="col-span-2">
                  <Input
                    label="Base URL"
                    description="Blank = api.openai.com"
                    className="mono"
                    value={form.base_url}
                    placeholder="https://api.openai.com/v1"
                    onChange={(e) => set("base_url", e.target.value)}
                  />
                </div>
                <Field label="API" className="col-span-2">
                  <SegmentedControl
                    value={form.protocol}
                    onValueChange={(v) => set("protocol", v)}
                    options={[
                      { value: "chat", label: "Chat Completions" },
                      { value: "responses", label: "Responses" },
                    ]}
                  />
                </Field>
              </>
            )}
            {form.kind === "cloudflare" && (
              <>
                <Input
                  label="Account ID"
                  description="Dashboard → Workers AI → REST API"
                  className="mono"
                  value={form.account_id}
                  placeholder="32 hex characters"
                  onChange={(e) => set("account_id", e.target.value.trim())}
                />
                <Field label="Protocol" hint="Responses: gpt-oss models only">
                  <SegmentedControl
                    value={form.protocol}
                    onValueChange={(v) => set("protocol", v)}
                    options={[
                      { value: "chat", label: "Chat" },
                      { value: "responses", label: "Responses" },
                    ]}
                  />
                </Field>
              </>
            )}
            {foundry && (
              <>
                <Field label="API" hint="OpenAI v1 serves GPT, DeepSeek, Grok and other Foundry Models" className="col-span-2">
                  <SegmentedControl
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
                    description="Paste the endpoint or type the name"
                    className="mono"
                    value={form.resource}
                    placeholder="my-foundry-resource"
                    onChange={(e) => set("resource", e.target.value)}
                  />
                </div>
                {form.foundry_api === "openai" && (
                  <Field label="Protocol">
                    <SegmentedControl
                      value={form.protocol}
                      onValueChange={(v) => set("protocol", v)}
                      options={[
                        { value: "chat", label: "Chat" },
                        { value: "responses", label: "Responses" },
                      ]}
                    />
                  </Field>
                )}
                {form.resource.trim() && <div className="mono col-span-2 -mt-1 truncate text-xs text-muted">{input.base_url}</div>}
              </>
            )}
            {form.kind === "anthropic" && (
              <div className="col-span-2">
                <Input
                  label="Base URL"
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
                <Input label="Region" className="mono" value={form.region} onChange={(e) => setRegion(e.target.value)} />
                <Field label="Protocol">
                  <SegmentedControl
                    value={form.protocol}
                    onValueChange={(v) => set("protocol", v)}
                    options={[
                      { value: "chat", label: "Chat" },
                      { value: "responses", label: "Responses" },
                    ]}
                  />
                </Field>
                <div className="col-span-2">
                  <Input
                    label="Base URL"
                    description="Follows the region"
                    className="mono"
                    value={form.base_url}
                    onChange={(e) => set("base_url", e.target.value)}
                  />
                </div>
                <div className="col-span-2">
                  <Input
                    label="Bedrock API key"
                    description={keepHint ?? "Bedrock console → API keys"}
                    type="password"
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
                <Input label="Region" className="mono" value={form.region} onChange={(e) => setRegion(e.target.value)} />
                <div />
                <Input
                  label="Access key id"
                  description={keepHint ?? "Blank = default AWS credential chain"}
                  className="mono"
                  value={form.aws_access_key_id}
                  onChange={(e) => set("aws_access_key_id", e.target.value)}
                />
                <Input
                  label="Secret access key"
                  type="password"
                  className="mono"
                  value={form.aws_secret_access_key}
                  onChange={(e) => set("aws_secret_access_key", e.target.value)}
                />
              </>
            ) : (
              <div className="col-span-2">
                <Input
                  label={form.kind === "cloudflare" ? "API token" : "API key"}
                  description={keepHint ?? (form.kind === "cloudflare" ? "Permissions: Workers AI Read + Edit" : foundry ? "Resource → Keys and Endpoint" : undefined)}
                  type="password"
                  autoComplete="off"
                  className="mono"
                  value={form.api_key}
                  placeholder={provider?.secret_configured ? "••••••••" : form.kind === "cloudflare" ? "Workers AI token" : foundry ? "Key 1 or Key 2" : "sk-…"}
                  onChange={(e) => set("api_key", e.target.value)}
                />
              </div>
            )}
            {foundry ? (
              <div className="col-span-2">
                <Input
                  label="Deployments"
                  description="Deployment names, comma-separated: Foundry can't list them for an API key"
                  className="mono"
                  value={form.deployments}
                  placeholder={form.foundry_api === "claude" ? "claude-sonnet-5-5" : "gpt-5.4-mini, DeepSeek-V3.1"}
                  onChange={(e) => set("deployments", e.target.value)}
                />
              </div>
            ) : (
              <Field
                label="Models"
                hint={form.models.length ? `${form.models.length} available · pick one when you run a prompt` : undefined}
                className="col-span-2"
              >
                {form.models.length ? (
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
                    Not loaded yet. <span className="font-medium text-ink-2">Load models</span> asks the provider what it serves
                    and tests the connection — no tokens spent.
                  </div>
                )}
              </Field>
            )}
          </div>
          <Switch label="Enabled" checked={form.enabled} onCheckedChange={(v) => set("enabled", v)} />
          {probe.data && (
            <div className={cn("fade-up rounded-lg px-3 py-2 text-xs", probe.data.ok ? "bg-ok-soft text-ok-ink" : "bg-danger-soft text-danger-ink")}>
              {probe.data.message}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

const MEDIA: MediaCapability[] = ["transcribe", "speech"];

function MediaModels({ provider }: { provider: Provider }) {
  const listed = MEDIA.filter((cap) => provider.media_support[cap] === null && provider.media_models[cap].length);
  if (!listed.length) return null;
  return (
    <div className="text-xs text-muted">
      Audio · {listed.map((cap) => `${provider.media_models[cap].length} ${cap}`).join(" · ")}
    </div>
  );
}
