// HTTP request and response contracts. The dashboard imports the types from this file
// (type-only), so it stays browser-safe: no imports beyond @hono/zod-openapi.
import { z } from "@hono/zod-openapi";

const n = z.number();
const count = n.int().nonnegative();
const id = z.uuid();
const nullableNumber = n.nullable();
const timestamp = z.iso.datetime();

export const errorResponse = {
  description: "Request failed",
  content: { "application/json": { schema: z.object({
    detail: z.string(),
    issues: z.array(z.object({ field: z.string(), message: z.string() })).optional(),
  }) } },
};

// ── auth ─────────────────────────────────────────────────────────────────────

export const loginInput = z.object({ key: z.string().min(1).max(512) });
export const loginResult = z.object({ csrf_token: z.string() });
export const session = loginResult.extend({ via: z.enum(["dashboard", "api"]) });

// ── runs ─────────────────────────────────────────────────────────────────────

/** One run: a prompt, a provider and a model. Blank optionals = the model's own defaults. */
export const runInput = z.strictObject({
  prompt_key: z.string().trim().min(1).max(80),
  variables: z.record(z.string(), z.unknown()).default({}),
  /** A provider id, or the provider's name. */
  provider_id: z.string().trim().min(1).max(160),
  model: z.string().trim().min(1).max(200),
  /** Default: the prompt's active version. */
  prompt_version_id: z.string().max(36).nullish(),
  temperature: n.min(0).max(2).nullish(),
  max_tokens: n.int().min(1).max(1_000_000).nullish(),
  /** Extra tries for failures the provider never processed (rate limit, overload). */
  retries: n.int().min(0).max(5).default(2),
});

const tokens = z.object({
  input_tokens: count,
  output_tokens: count,
  cache_read_tokens: count,
  cache_write_tokens: count,
});
export const runResult = z.object({
  prompt: z.string(),
  text: z.string(),
  /** Validated JSON, for prompts with an output schema (backend/src/llm/outputs.ts). */
  data: z.record(z.string(), z.unknown()).nullable(),
  usage: tokens.extend({ total_tokens: count }),
  cost_usd: nullableNumber,
  latency_ms: count,
  model: z.string(),
  provider: z.string(),
  prompt_version: count,
  prompt_digest: z.string(),
  call_ids: z.array(id),
  attempts: count,
});

// ── usage ────────────────────────────────────────────────────────────────────

export const daysQuery = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
});
export const callsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  prompt: z.string().max(80).optional(),
  status: z.enum(["ok", "error", ""]).optional(),
  /** Only calls created before this timestamp (paging). */
  before: z.string().max(40).optional(),
});
export const callId = z.object({ id });

export const rates = z.object({
  catalog_id: z.string(),
  model_id: z.string(),
  input: nullableNumber,
  output: nullableNumber,
  cache_read: nullableNumber,
  cache_write: nullableNumber,
  tiers: z.array(z.record(z.string(), z.unknown())).optional(),
  source: z.enum(["models.dev", "manual"]),
  output_limit: count.nullable().optional(),
});

export const call = tokens.extend({
  id,
  provider_name: z.string(),
  provider_kind: z.string(),
  model: z.string(),
  prompt_key: z.string(),
  prompt_version: count.nullable(),
  status: z.enum(["ok", "error"]),
  error: z.string().nullable(),
  cost_usd: nullableNumber,
  latency_ms: count,
  source: z.enum(["dashboard", "api", "job"]),
  job_id: z.string().nullable(),
  created_at: timestamp,
});
export const detail = call.extend({
  provider_id: z.string().nullable(),
  prompt_version_id: z.string().nullable(),
  prompt_digest: z.string().nullable(),
  user_id: z.string().nullable(),
  pricing: rates.nullable(),
  /** The rendered prompt and the output, kept only with APP_LOG_LLM_PAYLOADS=true. */
  request: z.object({ system: z.string(), user: z.string() }).nullable(),
  response: z.string().nullable(),
});
export const cleared = z.object({ deleted: count });

const metrics = z.object({
  calls: count,
  cost_usd: n,
  tokens: count,
  errors: count,
  avg_latency_ms: n,
});
export const usage = z.object({
  days: count,
  since: timestamp,
  generated_at: timestamp,
  totals: tokens.omit({ cache_write_tokens: true }).extend({
    calls: count,
    errors: count,
    error_rate: n,
    cost_usd: n,
    unpriced_calls: count,
    p50_latency_ms: count,
    p95_latency_ms: count,
  }),
  by_day: z.array(metrics.extend({ day: z.iso.date() })),
  by_model: z.array(metrics.extend({ model: z.string(), provider_name: z.string() })),
  by_prompt: z.array(metrics.extend({ prompt_key: z.string() })),
});

export type Session = z.infer<typeof session>;
/** The body of POST /api/runs as sent (optionals may be left out). */
export type RunInput = z.input<typeof runInput>;
/** The body of POST /api/runs once validated (defaults filled in). */
export type RunRequest = z.output<typeof runInput>;
export type RunResult = z.infer<typeof runResult>;
export type Rates = z.infer<typeof rates>;
export type UsageSummary = z.infer<typeof usage>;
export type LlmCall = z.infer<typeof call>;
export type LlmCallDetail = z.infer<typeof detail>;

// ── jobs / health ────────────────────────────────────────────────────────────

/** Workers are online while one has checked in within the last 45 seconds. */
export const workerStatus = z.object({
  online: z.boolean(),
  workers: count,
  queued: count,
  running: count,
});
/** Anyone gets `status`; the rest only a caller with a valid session or the access key. */
export const health = z.object({
  status: z.literal("ok"),
  environment: z.string().optional(),
  database_ms: n.optional(),
  worker: workerStatus.optional(),
});

export const jobStatus = z.enum(["queued", "running", "succeeded", "failed", "interrupted", "cancelled"]);
export const jobInput = z.strictObject({
  /** A registered job kind, e.g. `llm.run` (its payload is a run request). */
  kind: z.string().trim().min(1).max(80),
  payload: z.record(z.string(), z.unknown()).default({}),
});
export const job = z.object({
  id,
  kind: z.string(),
  status: jobStatus,
  payload: z.record(z.string(), z.unknown()),
  /** What the handler returned: a run result for `llm.run`. */
  result: z.record(z.string(), z.unknown()).nullable(),
  error: z.string().nullable(),
  attempts: count,
  created_by: z.string().nullable(),
  created_at: timestamp,
  started_at: timestamp.nullable(),
  finished_at: timestamp.nullable(),
});
export const jobList = z.object({ worker: workerStatus, jobs: z.array(job) });
export const jobId = z.object({ id });

export type WorkerStatus = z.infer<typeof workerStatus>;
export type Health = z.infer<typeof health>;
export type JobStatus = z.infer<typeof jobStatus>;
export type JobInput = z.input<typeof jobInput>;
export type Job = z.infer<typeof job>;
// ── prompts ──────────────────────────────────────────────────────────────────

const revision = n.int().min(1);
const promptBody = {
  system: z.string().trim().max(100_000).default(""),
  /** The user message the model receives; usually carries the input variables. */
  user_template: z.string().trim().min(1).max(100_000),
  note: z.string().trim().max(500).default(""),
};
export const promptKey = z.object({ key: z.string().max(80) });
export const promptCreate = z.strictObject({
  key: z.string().trim().regex(/^[a-z][a-z0-9_-]{0,79}$/, "Use lowercase letters, digits, - and _, starting with a letter."),
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(500).default(""),
  ...promptBody,
});
export const promptMeta = z.strictObject({
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(500).default(""),
  revision,
});
export const draftStart = z.object({
  /** Copy this version; default: the active version, else the newest. */
  from_version_id: z.uuid().nullish(),
});
export const draftSave = z.strictObject({ ...promptBody, revision });
export const publishInput = z.strictObject({
  revision,
  note: z.string().trim().max(500).default(""),
  /** Point runs at the new version right away. */
  activate: z.boolean().default(true),
});
export const activateInput = z.strictObject({ version_id: z.uuid() });

export const promptVersion = z.object({
  id,
  prompt_key: z.string(),
  version: count,
  status: z.enum(["draft", "published", "retired"]),
  system: z.string(),
  user_template: z.string(),
  variables: z.array(z.string()),
  note: z.string(),
  source: z.enum(["ui", "file"]),
  digest: z.string(),
  revision: count,
  created_by: z.string().nullable(),
  created_at: timestamp,
  published_at: timestamp.nullable(),
  call_count: count,
});
export const promptSummary = z.object({
  key: z.string(),
  name: z.string(),
  description: z.string(),
  active_version_id: z.string().nullable(),
  active_version: count.nullable(),
  active_digest: z.string().nullable(),
  published_count: count,
  has_draft: z.boolean(),
  /** Runs return validated JSON (schema in backend/src/llm/outputs.ts). */
  structured: z.boolean(),
  revision: count,
  created_at: timestamp,
  updated_at: timestamp,
});
export const promptDetail = promptSummary.extend({
  versions: z.array(promptVersion),
  output_schema: z.record(z.string(), z.unknown()).nullable(),
});
export const auditEvent = z.object({
  id,
  actor: z.string().nullable(),
  entity_id: z.string(),
  action: z.string(),
  detail: z.record(z.string(), z.unknown()),
  created_at: timestamp,
});

export type PromptVersion = z.infer<typeof promptVersion>;
export type PromptSummary = z.infer<typeof promptSummary>;
export type PromptDetail = z.infer<typeof promptDetail>;
export type PromptCreateInput = z.input<typeof promptCreate>;
export type DraftSaveInput = z.input<typeof draftSave>;
export type PublishInput = z.input<typeof publishInput>;
export type AuditEvent = z.infer<typeof auditEvent>;
// ── providers / models / settings ───────────────────────────────────────────

export const providerKind = z.enum(["openai", "anthropic", "bedrock", "google"]);

// Endpoints that are "openai" or "anthropic" providers at a URL of a known shape. The LLM
// layer (src/llm/backends.ts) uses the same patterns.
export const WORKERS_AI_URL = /^(https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/[0-9a-f]{32}\/ai)\/v1$/i;
const FOUNDRY_RESOURCE = "([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)";
export const FOUNDRY_OPENAI_URL = new RegExp(
  `^https://${FOUNDRY_RESOURCE}\\.(?:openai\\.azure\\.com|services\\.ai\\.azure\\.com)/openai/v1$`, "i");
export const FOUNDRY_CLAUDE_URL = new RegExp(`^https://${FOUNDRY_RESOURCE}\\.services\\.ai\\.azure\\.com/anthropic$`, "i");
export const AZURE_AI_HOST = /^https?:\/\/[^/]+\.(?:openai|services\.ai|cognitiveservices)\.azure\.com(?:\/|$)/i;
const BASE_URL = /^https?:\/\/[^\s/?#]+[^\s?#]*$/;
const API_SUFFIX = /\/(?:chat\/completions|responses|messages)$/;
const CLOUDFLARE = /^https?:\/\/api\.cloudflare\.com(?:\/|$)/i;
const AWS_REGION = /^[a-z]{2}(?:-[a-z]+)+-\d$/;

/** Filled from the provider's model list; a Foundry resource's are typed-in deployment names. */
const modelIds = z.array(z.string()).max(2000).default([])
  .transform((models) => [...new Set(models.map((model) => model.trim()).filter(Boolean))])
  .refine((models) => models.every((model) => model.length <= 200), "Model ids must be at most 200 characters.");

const providerFields = {
  name: z.string().trim().min(1).max(160),
  kind: providerKind,
  protocol: z.enum(["chat", "responses"]).default("chat"),
  base_url: z.string().trim().max(500).default(""),
  region: z.string().trim().max(60).default(""),
  /** models.dev provider id for prices; blank = derived from kind and base URL. */
  catalog_id: z.string().trim().max(80).default(""),
  models: modelIds,
  enabled: z.boolean().default(true),
  /** Blank secret fields keep the stored secret on update. */
  api_key: z.string().trim().max(4000).default(""),
  aws_access_key_id: z.string().trim().max(200).default(""),
  aws_secret_access_key: z.string().trim().max(400).default(""),
};

type ProviderFields = z.output<ReturnType<typeof z.strictObject<typeof providerFields>>>;

/** The rules each kind's endpoint needs; normalises the base URL (no trailing /). */
function checkProvider<Body extends ProviderFields>(body: Body, ctx: z.RefinementCtx): Body {
  const fail = (message: string, path: string) => {
    ctx.addIssue({ code: "custom", message, path: [path] });
    return z.NEVER;
  };
  let baseUrl = body.base_url;
  if (baseUrl) {
    if (!BASE_URL.test(baseUrl)) return fail("Base URL must be an http(s) URL without query or fragment.", "base_url");
    baseUrl = baseUrl.replace(/\/+$/, "");
    if (API_SUFFIX.test(baseUrl)) return fail("Use the API root as base URL, e.g. https://api.openai.com/v1.", "base_url");
    if (body.kind === "openai" && CLOUDFLARE.test(baseUrl) && !WORKERS_AI_URL.test(baseUrl)) {
      return fail("Workers AI's base URL is https://api.cloudflare.com/client/v4/accounts/<account id>/ai/v1, " +
        "with your 32-character account id.", "base_url");
    }
    if (AZURE_AI_HOST.test(baseUrl)) {
      if (body.kind === "openai" && !FOUNDRY_OPENAI_URL.test(baseUrl)) {
        return fail("Microsoft Foundry's base URL is https://<resource>.openai.azure.com/openai/v1, " +
          "with your resource name.", "base_url");
      }
      if (body.kind === "anthropic" && !FOUNDRY_CLAUDE_URL.test(baseUrl)) {
        return fail("Claude in Microsoft Foundry is at https://<resource>.services.ai.azure.com/anthropic, " +
          "with your resource name.", "base_url");
      }
    }
  }
  if (body.kind === "bedrock" && !AWS_REGION.test(body.region)) return fail("Bedrock needs an AWS region such as us-east-1.", "region");
  return { ...body, base_url: baseUrl, protocol: body.kind === "openai" ? body.protocol : "chat" };
}

export const providerWrite = z.strictObject(providerFields).transform(checkProvider);
export const providerUpdate = z.strictObject({ ...providerFields, revision: count.min(1) }).transform(checkProvider);
/** A connection test of a saved provider (`provider_id`, which reuses its stored key) or a draft. */
export const providerProbe = z.strictObject({
  ...providerFields,
  provider_id: z.string().max(36).default(""),
  model: z.string().max(200).default(""),
}).transform(checkProvider);
export const providerId = z.object({ id: z.string().min(1).max(36) });

/** A provider as the API shows it: never the secret, only whether one is set and a hint. */
export const provider = z.object({
  id: z.string(),
  name: z.string(),
  kind: providerKind,
  protocol: z.enum(["chat", "responses"]),
  base_url: z.string(),
  region: z.string(),
  catalog_id: z.string(),
  models: z.array(z.string()),
  enabled: z.boolean(),
  revision: count,
  secret_configured: z.boolean(),
  secret_hint: z.string(),
  last_tested_at: timestamp.nullable(),
  last_test_ok: z.boolean().nullable(),
  last_test_ms: count.nullable(),
  last_test_message: z.string().nullable(),
  created_at: timestamp,
  updated_at: timestamp,
});

/** A connection test loads the provider's model list (no tokens spent). */
export const probeResult = z.object({
  ok: z.boolean(),
  latency_ms: count,
  message: z.string(),
  models: z.array(z.string()).optional(),
});

export const modelsQuery = z.object({
  catalog: z.string().max(80).default(""),
  q: z.string().max(200).default(""),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export const catalogModel = z.object({
  catalog_id: z.string(),
  model_id: z.string(),
  name: z.string(),
  input: nullableNumber,
  output: nullableNumber,
  cache_read: nullableNumber,
  cache_write: nullableNumber,
  tiers: z.array(z.record(z.string(), z.unknown())),
  context_limit: count.nullable(),
  output_limit: count.nullable(),
  reasoning: z.boolean(),
  source: z.enum(["models.dev", "manual"]),
  updated_at: timestamp,
});

export const modelsResponse = z.object({
  summary: z.object({ models: count, catalogs: count, updated_at: timestamp.nullable() }),
  catalogs: z.array(z.object({ catalog_id: z.string(), models: count })),
  models: z.array(catalogModel),
});

export const syncResult = z.object({ models: count, catalogs: count, manual_kept: count });

/** A price you set by hand (USD per 1M tokens). A models.dev sync never overwrites it. */
export const manualPrice = z.strictObject({
  catalog_id: z.string().trim().min(1).max(80),
  model_id: z.string().trim().min(1).max(200),
  name: z.string().trim().max(200).default(""),
  input: n.min(0).max(100_000),
  output: n.min(0).max(100_000),
  cache_read: n.min(0).max(100_000).nullish(),
  cache_write: n.min(0).max(100_000).nullish(),
});

export const navPosition = z.enum(["top", "side"]);
/** Workspace settings (Configure → Layout), shared by everyone who signs in. */
export const workspaceSettings = z.object({ nav_position: navPosition });
/** Fields left out keep their value. */
export const settingsUpdate = z.strictObject({ nav_position: navPosition.nullish() });

export type ProviderKind = z.infer<typeof providerKind>;
export type Provider = z.infer<typeof provider>;
/** POST /api/providers as sent (optionals may be left out). */
export type ProviderInput = z.input<typeof providerWrite>;
export type ProviderWrite = z.output<typeof providerWrite>;
export type ProviderUpdate = z.output<typeof providerUpdate>;
export type ProviderProbe = z.output<typeof providerProbe>;
export type ProbeResult = z.infer<typeof probeResult>;
export type CatalogModel = z.infer<typeof catalogModel>;
export type ModelsResponse = z.infer<typeof modelsResponse>;
export type SyncResult = z.infer<typeof syncResult>;
export type ManualPrice = z.output<typeof manualPrice>;
export type NavPosition = z.infer<typeof navPosition>;
export type WorkspaceSettings = z.infer<typeof workspaceSettings>;
export type SettingsUpdate = z.output<typeof settingsUpdate>;
