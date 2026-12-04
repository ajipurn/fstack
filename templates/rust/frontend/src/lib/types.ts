/** The API's JSON, as backend/src/routes.rs and auth.rs send it. */

export type Session = { via: "dashboard" | "api"; csrf_token: string };

export type Agent = { model: string | null; provider: string };

export type Health = { ok: boolean; worker: { online: boolean; workers: number; queued: number; running: number } };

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
  awaiting: string | null;
  turns: number;
  steps: Step[];
  usage: { calls: number; input_tokens: number; output_tokens: number; cost_usd: number | null };
};

export type Decision = "approved" | "rejected";

export type UsageSummary = {
  calls: number;
  errors: number;
  unpriced: number;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number | null;
  avg_latency_ms: number | null;
  days: { day: string; calls: number; tokens: number; cost_usd: number | null }[];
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
