import type { Effort } from "@/components/pui/blocks/model-picker/model-picker";
import type { Job, StoredFile } from "../../lib/types";

/** A tool an agent may be given (GET /agents/tools). `read_only: false` ones change
 * something: the run waits for a person to approve each call. */
export type AgentTool = { name: string; description: string; read_only: boolean };

/** What a person sets on an agent. Blank temperature and max tokens = the model's defaults. */
export type AgentSettings = {
  name: string;
  description: string;
  provider_id: string;
  model: string;
  tools: string[];
  /** 1–20 model turns before a run gives up. */
  max_turns: number;
  temperature: number | null;
  max_tokens: number | null;
  /** How long a reasoning model thinks; null = its own default. */
  reasoning_effort: Effort | null;
};

/** POST /agents: the instructions become a published prompt (`prompt_key`), edited in Prompts. */
export type AgentCreate = AgentSettings & { instructions: string };

export type AgentSummary = AgentSettings & {
  id: string;
  prompt_key: string;
  revision: number;
  runs: number;
  last_run_at: string | null;
  created_at: string;
  updated_at: string;
};

/** `prompt` is the active version of its instructions, or null when there is none (runs can't start). */
export type Agent = AgentSummary & { prompt: { id: string; version: number; digest: string; system: string } | null };

/** `waiting`: a call that changes something waits for a person. A run whose job stopped
 * part-way shows how it stopped (`interrupted`, `failed`, `cancelled`) and is `resumable`. */
export type AgentRunStatus = "queued" | "running" | "waiting" | "completed" | "failed" | "cancelled" | "interrupted";

export type AgentRunSummary = {
  id: string;
  /** The session it is a turn of, and which turn (1 for the first). */
  session_id: string;
  seq: number;
  agent_id: string;
  agent_name: string;
  /** The first 300 characters in a list; all of it in a run's detail. */
  input: string;
  status: AgentRunStatus;
  model: string;
  turns: number;
  error: string | null;
  approval_label: string | null;
  /** While waiting: the call to approve, as a sentence (`Save a note: "…"`). */
  awaiting: string | null;
  job_id: string | null;
  job_status: Job["status"] | null;
  resumable: boolean;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
};

/** A run's provider requests; `cost_usd` is null once any of them is unpriced. */
export type AgentUsage = { calls: number; input_tokens: number; output_tokens: number; cost_usd: number | null };

/** From its last turn: `idle` once that finished, so it takes the next input; `stopped` while
 * that turn's job stopped part-way (resume or cancel it); otherwise the turn's status. */
export type AgentSessionStatus = "idle" | "queued" | "running" | "waiting" | "stopped";

/** A conversation with an agent: each input is a run (a turn), which sees the completed turns
 * before it. It keeps the prompt version, provider and model it started with. */
export type AgentSession = {
  id: string;
  agent_id: string;
  agent_name: string;
  prompt_key: string;
  prompt_version_id: string;
  prompt_version: number | null;
  provider_id: string;
  provider: string | null;
  model: string;
  created_by: string | null;
  created_at: string;
  status: AgentSessionStatus;
  last_activity_at: string;
  runs: AgentSessionRun[];
  /** Its model requests, one per attempt; a model step names its own (`output.call_id`). */
  calls: AgentSessionCall[];
  usage: AgentUsage;
};

/** A turn of a session, with its answer, images and journal. */
export type AgentSessionRun = AgentRunSummary & { answer: string | null; attachments: StoredFile[]; steps: AgentStep[] };

/** A model request a session's run made. `cost_usd` null: unpriced. */
export type AgentSessionCall = {
  id: string;
  run_id: string;
  status: "ok" | "error";
  error: string | null;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number | null;
  latency_ms: number;
  created_at: string;
};

/** A row of an agent's sessions (GET /agents/{id}/sessions): `input` is its first, cut to 300
 * characters, `runs` how many turns it has. */
export type AgentSessionSummary = {
  id: string;
  agent_id: string;
  agent_name: string;
  provider_id: string;
  model: string;
  created_at: string;
  input: string;
  runs: number;
  status: AgentSessionStatus;
  last_activity_at: string;
  usage: AgentUsage;
};

export type AgentToolCall = { id: string; name: string; arguments: Record<string, unknown> };

type StepTimes = { name: string; started_at: string; finished_at: string };

export type AgentStep =
  /** `call_id`: the request that made it (steps from before it was kept have none). */
  | (StepTimes & { kind: "model"; output: { text: string; calls: AgentToolCall[]; call_id?: string } })
  /** `ran`: false for an unknown tool, a rejected call or bad arguments (steps from before it
   * was kept have none). */
  | (StepTimes & { kind: "tool"; output: { name: string; arguments: Record<string, unknown>; output: string; ran?: boolean } })
  /** `reason` is the note a rejection sends the agent; `awaiting` the sentence the person
   * decided on. Approvals recorded before either was kept have neither. */
  | (StepTimes & { kind: "approval"; output: { decision: "approved" | "rejected"; by: string; reason?: string; awaiting?: string } });

export type AgentNote = { id: string; step: string; body: string; created_at: string };

export type AgentRunDetail = AgentRunSummary & {
  answer: string | null;
  provider: string | null;
  prompt_key: string;
  prompt_version: number | null;
  steps: AgentStep[];
  notes: AgentNote[];
  usage: AgentUsage;
  attachments: StoredFile[];
};
