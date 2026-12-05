/** The API's JSON, as backend/src/routes.rs and auth.rs send it. */

/** `via` is "dashboard" for the cookie session, "api" for a bearer key. */
export type Session = { via: "dashboard" | "api"; csrf_token: string };

/**
 * Signed in (the session or the key): the environment and the agent workers, which run inside
 * the API, so they're online whenever it answers. Anyone else gets only `{ status: "ok" }`.
 * `ok` is the older field, kept for scripts that read it.
 */
export type Health = {
  status: "ok";
  ok?: boolean;
  environment?: string;
  worker?: { online: boolean; workers: number; queued: number; running: number };
};

/**
 * What new runs use (backend/src/setup.rs): a provider from Configure → Providers, one of its
 * models, and the active version of the `agent` prompt. `problem` says what to set up first.
 */
export type Agent = {
  provider_id: string | null;
  provider: string | null;
  model: string | null;
  prompt: { key: string; version: number; digest: string } | null;
  problem: string | null;
};

export type RunStatus = "queued" | "running" | "waiting" | "completed" | "failed";

export type RunSummary = {
  id: string;
  question: string;
  status: RunStatus;
  created_at: string;
  finished_at: string | null;
};

export type Step = {
  name: string;
  kind: "model" | "tool" | "approval";
  /** The recorded result: a model Reply, a tool's output, or "approved"/"rejected". */
  output: unknown;
  tries: number;
  started_at: string;
  finished_at: string;
};

export type Run = RunSummary & {
  answer: string | null;
  error: string | null;
  /** While waiting: what the tool call a person has to approve would do. */
  awaiting: string | null;
  turns: number;
  /** What it was queued with; null for runs from before providers were set in the dashboard. */
  provider: string | null;
  model: string | null;
  prompt_version: number | null;
  steps: Step[];
  usage: { calls: number; input_tokens: number; output_tokens: number; cost_usd: number | null };
};

export type Decision = "approved" | "rejected";

export type UsageDay = { day: string; calls: number; tokens: number; cost_usd: number | null };

export type ModelUsage = {
  provider: string;
  model: string;
  calls: number;
  errors: number;
  tokens: number;
  cost_usd: number | null;
  avg_latency_ms: number | null;
};

/** Totals over the range, every day of it (empty ones too) and the models used. */
export type UsageSummary = {
  calls: number;
  errors: number;
  /** Successful calls without a price: Configure → Models & pricing has none for the model. */
  unpriced: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number | null;
  avg_latency_ms: number | null;
  days: UsageDay[];
  by_model: ModelUsage[];
};

export type Call = {
  id: string;
  run_id: string | null;
  provider: string;
  model: string;
  status: "ok" | "error";
  error: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cost_usd: number | null;
  latency_ms: number;
  created_at: string;
};

export type NavPosition = "top" | "side";
/** Configure → Layout, the same for everyone who signs in. */
export type WorkspaceSettings = { nav_position: NavPosition };

// ── Configure: backend/src/providers.rs, pricing.rs, prompts.rs ─────────────

/** "openai" also covers every OpenAI-compatible URL (Workers AI, Foundry, Bedrock Mantle…). */
export type ProviderKind = "openai" | "anthropic" | "bedrock" | "google";

/** A provider as the API shows it: never the key, only whether one is set and a hint. */
export type Provider = {
  id: string;
  name: string;
  kind: ProviderKind;
  protocol: "chat" | "responses";
  base_url: string;
  region: string;
  /** The models.dev catalog its prices come from. */
  catalog_id: string;
  models: string[];
  enabled: boolean;
  revision: number;
  secret_configured: boolean;
  secret_hint: string;
  last_tested_at: string | null;
  last_test_ok: boolean | null;
  last_test_ms: number | null;
  last_test_message: string | null;
  created_at: string;
  updated_at: string;
};

/** A connection test loads the provider's model list (no tokens spent). */
export type ProbeResult = { ok: boolean; latency_ms: number; message: string; models?: string[] };

/** USD per million tokens, from models.dev or set by hand. */
export type CatalogModel = {
  catalog_id: string;
  model_id: string;
  name: string;
  input: number | null;
  output: number | null;
  cache_read: number | null;
  cache_write: number | null;
  tiers: Record<string, unknown>[];
  context_limit: number | null;
  output_limit: number | null;
  reasoning: boolean;
  source: "models.dev" | "manual";
  updated_at: string;
};

export type ModelsResponse = {
  summary: { models: number; catalogs: number; updated_at: string | null };
  catalogs: { catalog_id: string; models: number }[];
  models: CatalogModel[];
};

export type SyncResult = { models: number; catalogs: number; manual_kept: number };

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
  created_by: string | null;
  created_at: string;
  published_at: string | null;
  call_count: number;
};

export type PromptSummary = {
  key: string;
  name: string;
  description: string;
  active_version_id: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
  active_version: number | null;
  active_digest: string | null;
  published_count: number;
  has_draft: boolean;
};

/** Newest version first. */
export type PromptDetail = PromptSummary & { versions: PromptVersion[] };
