import type { Effort } from "pui/model-picker";

/** A permission's id, as the API's registry names it (backend app/core/permissions.py):
 *  "prompts.view". GET /api/roles/permissions lists them with their titles. */
export type Permission = string;

/** `via` is "dashboard" for the cookie session, "api" for a bearer key. `member` and `role`
 *  are null for the owner's key (APP_ACCESS_KEY), which holds every permission. */
export type Session = {
  via: "dashboard" | "api";
  csrf_token: string;
  member: { id: string; name: string } | null;
  role: { id: string; name: string } | null;
  permissions: Permission[];
};

export type PermissionSpec = { permission: Permission; area: string; title: string };

/** A role: what its members may do. `members` counts them. */
export type Role = {
  id: string;
  name: string;
  permissions: Permission[];
  members: number;
  created_at: string;
  updated_at: string;
};

/** A person with a key of their own and one role; no two share a name, whatever its case.
 *  `last_seen_at` is their last sign-in, null until the first. The key itself is shown once. */
export type Member = {
  id: string;
  name: string;
  role_id: string;
  last_seen_at: string | null;
  key_created_at: string;
  created_at: string;
};

/** A key as it is issued, shown this once. */
export type IssuedKey = { id: string; name: string; key: string };

export type ProviderKind = "openai" | "anthropic" | "bedrock" | "google";

export type Provider = {
  id: string;
  name: string;
  kind: ProviderKind;
  protocol: "chat" | "responses";
  base_url: string;
  region: string;
  catalog_id: string;
  models: string[];
  /** The listed models each media capability can use (empty when none were listed). */
  media_models: Record<MediaCapability, string[]>;
  /** Each media capability → null when this provider has it, else why not. */
  media_support: Record<MediaCapability, string | null>;
  enabled: boolean;
  revision: number;
  secret_configured: boolean;
  secret_hint: string;
  last_tested_at: string | null;
  last_test_ok: boolean | null;
  last_test_ms: number | null;
  last_test_message: string | null;
  updated_at: string;
};

/** A provider's listed model with what its catalog knows (`/providers/{id}/models`): prices
 *  are the ones its calls are billed at, per 1M tokens. null = unknown. */
/** `reasoning`: its catalog says it reasons, so it may take a reasoning effort. */
export type ProviderModel = { id: string; name: string | null; context: number | null; input: number | null; output: number | null; reasoning: boolean };

export type Capability = "text" | MediaCapability;
export type MediaCapability = "transcribe" | "speech";

/** A connection test loads the provider's model lists (no tokens spent). */
export type ProbeResult = {
  ok: boolean;
  latency_ms: number;
  message: string;
  models?: string[];
  media_models?: Record<MediaCapability, string[]>;
};

/** Prices for what isn't text tokens: USD per 1M audio tokens or image tokens sent, per
 * minute of audio heard, per 1M characters spoken. */
export type UnitRates = Partial<Record<"input_audio" | "output_audio" | "input_image" | "audio_minute" | "characters", number>>;

export type StoredFile = {
  id: string;
  purpose: "attachment" | "recording" | "speech";
  filename: string;
  content_type: string;
  bytes: number;
  sha256: string;
  created_at: string;
  url: string;
};

export type PromptVersion = {
  id: string;
  prompt_key: string;
  version: number;
  status: "draft" | "published" | "retired";
  system: string;
  user_template: string;
  variables: string[];
  note: string;
  source: "ui" | "file";
  digest: string;
  revision: number;
  /** "dashboard" or "api" for a version made in the app; null for one from `prompts/*.md`. */
  created_by: string | null;
  created_at: string;
  published_at: string | null;
  call_count: number;
};

/** Something a feature runs on a prompt, as people read it ("Nightly digest"), and its page
 *  ("/digests/nightly"). */
export type PromptUser = { label: string; href: string };

export type PromptSummary = {
  key: string;
  name: string;
  description: string;
  active_version_id: string | null;
  active_version: number | null;
  published_count: number;
  has_draft: boolean;
  /** Runs return validated JSON (schema in app/llm/outputs.py). */
  structured: boolean;
  /** What runs on it: it can't be deleted while something does. */
  used_by: PromptUser[];
  revision: number;
  updated_at: string;
};

export type PromptDetail = PromptSummary & {
  versions: PromptVersion[];
  output_schema: Record<string, unknown> | null;
};

export type Rates = {
  catalog_id: string;
  model_id: string;
  input: number | null;
  output: number | null;
  cache_read: number | null;
  cache_write: number | null;
  source: string;
  units?: UnitRates;
};

/** POST /runs and the payload of an llm.run job. Blank optionals = the model's defaults. */
export type RunInput = {
  prompt_key: string;
  variables: Record<string, string>;
  provider_id: string;
  model: string;
  prompt_version_id?: string;
  /** Parse the reply with this prompt's output schema instead of its own. */
  output?: string;
  temperature?: number;
  max_tokens?: number;
  /** How long a reasoning model thinks (the levels `EFFORT_LEVELS` offers); unset = its own default. */
  reasoning_effort?: Effort;
  /** Cap for the one retry after an answer cut off at max_tokens. Default: twice it, at most the model's limit (no retry when max_tokens is unset). */
  truncation_max_tokens?: number;
  /** Extra tries for failures the provider never processed (rate limit, overload, unreachable). Default 2. */
  retries?: number;
};

export type RunResult = {
  prompt: string;
  text: string;
  data: Record<string, unknown> | null;
  usage: { input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number; total_tokens: number };
  cost_usd: number | null;
  latency_ms: number;
  model: string;
  provider: string;
  prompt_version: number;
  prompt_digest: string;
  attempts: number;
  call_ids: string[];
};

export type CatalogModel = {
  catalog_id: string;
  model_id: string;
  name: string;
  input: number | null;
  output: number | null;
  cache_read: number | null;
  cache_write: number | null;
  context_limit: number | null;
  output_limit: number | null;
  reasoning: boolean;
  unit_rates: UnitRates;
  source: "models.dev" | "manual";
  updated_at: string;
};

/** A catalog model: what the Models page deletes and restores. */
export type PriceKey = { catalog_id: string; model_id: string };

export type ModelsResponse = {
  /** `deleted`: models deleted on the Models page (no call is billed at them). */
  summary: { models: number; catalogs: number; updated_at: string | null; deleted: number };
  catalogs: { catalog_id: string; models: number }[];
  models: CatalogModel[];
};

/** A group's requests, as the summary counts them: `audio_seconds` heard, `characters` spoken. */
export type UsageRow = {
  calls: number;
  cost_usd: number;
  tokens: number;
  errors: number;
  avg_latency_ms: number;
  audio_seconds: number;
  characters: number;
};

/** Whole days in the workspace's time zone, both included, as YYYY-MM-DD. */
export type DayRange = { start: string; end: string };

export type UsageSummary = {
  /** How many days the figures cover, from `since`. */
  days: number;
  /** The first moment counted (UTC): `days` before the request, or the range's first day at midnight in the workspace's zone. */
  since: string;
  /** The provider every figure is narrowed to (`?provider=`), or null for all of them. */
  provider_id: string | null;
  /** The capability every figure is narrowed to (`?capability=`), or null for all. */
  capability: Capability | null;
  totals: {
    calls: number;
    errors: number;
    error_rate: number;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    audio_seconds: number;
    characters: number;
    cost_usd: number;
    unpriced_calls: number;
    p50_latency_ms: number;
    p95_latency_ms: number;
  };
  by_day: (UsageRow & { day: string })[];
  by_model: (UsageRow & { model: string; provider_name: string })[];
  by_provider: (UsageRow & { provider_id: string | null; provider_name: string })[];
  by_prompt: (UsageRow & { prompt_key: string })[];
  by_capability: (UsageRow & { capability: Capability })[];
};

export type LlmCall = {
  id: string;
  provider_id: string | null;
  provider_name: string;
  provider_kind: string;
  model: string;
  prompt_key: string;
  prompt_version: number | null;
  status: "ok" | "error";
  error: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  capability: Capability;
  audio_seconds: number;
  characters: number;
  cost_usd: number | null;
  latency_ms: number;
  source: string;
  job_id: string | null;
  created_at: string;
};

export type LlmCallDetail = LlmCall & {
  prompt_digest: string | null;
  pricing: Rates | null;
  /** How many of the tokens were audio or images (only the ones that weren't zero). */
  usage_detail: Partial<Record<"input_audio_tokens" | "output_audio_tokens" | "input_image_tokens", number>>;
  /** A prompt run's `{system, user}`; other requests log their own shape. */
  request: ({ system: string; user: string } & Record<string, unknown>) | Record<string, unknown> | null;
  response: string | null;
};

/** `workers` counts job slots (APP_WORKER_CONCURRENCY of each live worker), not processes. */
export type WorkerStatus = { online: boolean; workers: number; queued: number; running: number };

/** Signed out, `/api/health` answers `{ status: "ok" }` alone; the rest needs a session. */
export type Health = {
  status: string;
  service?: string;
  environment?: string;
  database_ms?: number;
  worker?: WorkerStatus;
};

export type Job = {
  id: string;
  kind: string;
  status: "queued" | "running" | "succeeded" | "failed" | "interrupted" | "cancelled";
  payload: Record<string, unknown>;
  result: RunResult | null;
  created_by: string | null;
  error: string | null;
  /** Runs so far: a requeued job keeps counting. */
  attempts: number;
  /** Higher is claimed first (-100 to 100, default 0). */
  priority: number;
  /** What its handler last reported, or null before the first report. */
  progress: JobProgress | null;
  /** Cancelled while it ran, and that run hasn't returned yet: it can't run again until it has. */
  stopping: boolean;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
};

/** `done` of `total` steps (null while the total isn't known) and a short note. */
export type JobProgress = { done: number; total: number | null; message: string };

/** Workspace settings (Configure → Layout), shared by everyone who signs in. */
export type NavPosition = "top" | "side";
/** pui's theme options, for the whole workspace (Configure → Appearance). "project" is the
 *  project's own accent (`fstack new --accent`). */
export type Accent = "project" | "iris" | "blue" | "jade" | "amber" | "rose";
export type Density = "compact" | "default" | "comfortable";
export type Radius = "none" | "small" | "medium" | "large" | "full";
/** Percent of pui's sizes: type, spacing and controls. */
export type Scale = 90 | 95 | 100 | 105 | 110;
/** `timezone`: the IANA zone times show in, whose midnights start Usage's and Overview's days. */
export type WorkspaceSettings = { nav_position: NavPosition; accent: Accent; density: Density; radius: Radius; scale: Scale; timezone: string };
