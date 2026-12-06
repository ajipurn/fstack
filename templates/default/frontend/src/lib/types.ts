/** `via` is "dashboard" for the cookie session, "api" for a bearer key. */
export type Session = { via: "dashboard" | "api"; csrf_token: string };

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

/** What a request did: a model answered (text), heard audio, spoke text, or made images. */
export type Capability = "text" | MediaCapability;
export type MediaCapability = "transcribe" | "speech" | "image";

/** A connection test loads the provider's model lists (no tokens spent). */
export type ProbeResult = {
  ok: boolean;
  latency_ms: number;
  message: string;
  models?: string[];
  media_models?: Record<MediaCapability, string[]>;
};

/** Prices for what isn't text tokens: USD per 1M audio or image tokens, per minute of
 * audio heard, per 1M characters spoken, per image made. */
export type UnitRates = Partial<
  Record<"input_audio" | "output_audio" | "input_image" | "output_image" | "audio_minute" | "characters" | "image", number>
>;

/** A file uploaded or made (GET `url` serves it). */
export type StoredFile = {
  id: string;
  purpose: "attachment" | "recording" | "speech" | "image";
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
  created_at: string;
  published_at: string | null;
  call_count: number;
};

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

export type ModelsResponse = {
  summary: { models: number; catalogs: number; updated_at: string | null };
  catalogs: { catalog_id: string; models: number }[];
  models: CatalogModel[];
};

export type UsageRow = { calls: number; cost_usd: number; tokens: number; errors: number; avg_latency_ms: number };

export type UsageSummary = {
  days: number;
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
    images: number;
    cost_usd: number;
    unpriced_calls: number;
    p50_latency_ms: number;
    p95_latency_ms: number;
  };
  by_day: (UsageRow & { day: string })[];
  by_model: (UsageRow & { model: string; provider_name: string })[];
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
  /** Billed by other units: seconds of audio heard, characters spoken, images made. */
  audio_seconds: number;
  characters: number;
  images: number;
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
  usage_detail: Partial<Record<"input_audio_tokens" | "output_audio_tokens" | "input_image_tokens" | "output_image_tokens", number>>;
  /** A prompt run's `{system, user}`; other requests log their own shape. */
  request: ({ system: string; user: string } & Record<string, unknown>) | Record<string, unknown> | null;
  response: string | null;
};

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

/** GET /usage/jobs?id=…: a job's calls over every run of it. `cost_usd` is null once any call is unpriced. */
export type JobUsage = {
  calls: number;
  errors: number;
  /** Errors a later attempt of the same run made up for. */
  retried: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  tokens: number;
  unpriced_calls: number;
  cost_usd: number | null;
};

/** Workspace settings (Configure → Layout), shared by everyone who signs in. */
export type NavPosition = "top" | "side";
export type WorkspaceSettings = { nav_position: NavPosition };

/** A tool a model may call (GET /playground/tools). Only read-only ones run in the Playground. */
export type PlaygroundTool = { name: string; description: string; read_only: boolean };

/** A message of a Playground conversation as the API takes it. */
export type ChatMessage = { role: "user" | "assistant"; content: string; attachments?: string[] };

export type PlaygroundChat = {
  provider_id: string;
  model: string;
  system: string;
  messages: ChatMessage[];
  variables: Record<string, string>;
  prompt_version_id?: string;
  tools: string[];
  temperature?: number;
  max_tokens?: number;
  retries?: number;
};

export type ToolRun = { name: string; arguments: Record<string, unknown>; output: string; ok: boolean };

export type PlaygroundReply = {
  message: { role: "assistant"; content: string };
  tool_calls: ToolRun[];
  finish_reason: string | null;
  usage: RunResult["usage"];
  cost_usd: number | null;
  latency_ms: number;
  model: string;
  provider: string;
  prompt: { key: string; version: number } | null;
  call_ids: string[];
};
