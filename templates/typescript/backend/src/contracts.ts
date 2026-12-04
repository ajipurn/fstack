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
export const health = z.object({
  status: z.literal("ok"),
  environment: z.string(),
  database_ms: n,
  worker: workerStatus,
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
