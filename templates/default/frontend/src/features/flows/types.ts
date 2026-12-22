import type { Job } from "../../lib/types";

/** A flow of the catalog (GET /flows, in its order). Flows are code: the backend's
 * `features/flows/` lists them. `input_schema` is pydantic's JSON schema of its input
 * (`form.ts` reads it), `prompts` the prompt keys its nodes run. */
export type FlowSummary = {
  name: string;
  title: string;
  about: string;
  input_schema: Record<string, unknown>;
  prompts: string[];
  runs: number;
  last_run_at: string | null;
};

/** GET /flows/{name}/graph: the flow as its code has it now. Edges name the nodes, and
 * `__start__` and `__end__`; `when` is what the source's condition returns to take the edge,
 * null for one always taken. */
export type FlowGraph = { nodes: string[]; edges: { source: string; target: string; when: string | null }[] };

/** A run whose job stopped part-way shows how (`interrupted`, `failed`, `cancelled`) and is
 * `resumable`; so is one whose node failed (`failed`). */
export type FlowRunStatus = "queued" | "running" | "completed" | "failed" | "cancelled" | "interrupted";

/** A run's model requests; `cost_usd` is null once any of them is unpriced. */
export type FlowUsage = { calls: number; input_tokens: number; output_tokens: number; cost_usd: number | null };

/** A row of GET /flows/runs, newest first. */
export type FlowRunSummary = {
  id: string;
  flow: string;
  /** The flow's title; null once the catalog no longer has the flow. */
  title: string | null;
  /** The input's JSON text, its first 300 characters. */
  preview: string;
  provider_id: string;
  model: string;
  status: FlowRunStatus;
  error: string | null;
  job_id: string | null;
  job_status: Job["status"] | null;
  resumable: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
  usage: FlowUsage;
};

/** A node that finished, in the order they finished. `updates` is what the node returned
 * (null for a dynamic fan-out's one checkpoint). `invoke_id` is one pass of the run: a resume
 * starts another, whose first node follows `__start__`. `attempt` is the node's try that
 * succeeded (its retry policy), null for a dynamic fan-out. */
export type FlowCheckpoint = {
  id: string;
  invoke_id: string;
  node: string;
  prev_node: string;
  step: number;
  updated_fields: string[];
  attempt: number | null;
  dispatch_id: string | null;
  updates: Record<string, unknown> | null;
  created_at: string;
};

/** A model request the run made. `cost_usd` null: unpriced. */
export type FlowCall = {
  id: string;
  prompt_key: string;
  status: "ok" | "error";
  error: string | null;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number | null;
  latency_ms: number;
  created_at: string;
};

/** GET /flows/runs/{id}: the whole input, the final state (`output`, null until it
 * completes), its checkpoints and calls. `graph` is the flow's when the run was queued or
 * resumed (null for an older run, or a flow that can't be drawn), and `current_nodes` those
 * running, or where the run failed or stopped. */
export type FlowRunDetail = Omit<FlowRunSummary, "preview"> & {
  input: Record<string, unknown>;
  output: Record<string, unknown> | null;
  provider: string | null;
  graph: FlowGraph | null;
  current_nodes: string[];
  checkpoints: FlowCheckpoint[];
  calls: FlowCall[];
};

/** POST /flows/{name}/runs. */
export type FlowRunCreate = { input: Record<string, unknown>; provider_id: string; model: string };
