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

/** The model from backend/.env; `model` is null until APP_LLM_MODEL is set. */
export type Agent = { model: string | null; provider: string };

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
  /** Successful calls without a price: APP_LLM_INPUT_RATE / OUTPUT_RATE aren't set. */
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
