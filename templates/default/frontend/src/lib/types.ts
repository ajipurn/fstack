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

/** What a request did: a model answered (text), heard audio, or spoke text. */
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

/** A file uploaded or made (GET `url` serves it). */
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
  /** Billed by other units: seconds of audio heard, characters spoken. */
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
  finished_at: string | null;
};

export type AgentToolCall = { id: string; name: string; arguments: Record<string, unknown> };

type StepTimes = { name: string; started_at: string; finished_at: string };

/** One entry of a run's journal: a model turn, a tool call, or a person's decision on one. */
export type AgentStep =
  | (StepTimes & { kind: "model"; output: { text: string; calls: AgentToolCall[] } })
  | (StepTimes & { kind: "tool"; output: { name: string; arguments: Record<string, unknown>; output: string } })
  | (StepTimes & { kind: "approval"; output: { decision: "approved" | "rejected"; by: string } });

/** What a run's tools saved (the `save_note` tool). */
export type AgentNote = { id: string; step: string; body: string; created_at: string };

export type AgentRunDetail = AgentRunSummary & {
  answer: string | null;
  provider: string | null;
  prompt_key: string;
  prompt_version: number | null;
  steps: AgentStep[];
  notes: AgentNote[];
  /** The run's provider requests; `cost_usd` is null once any of them is unpriced. */
  usage: { calls: number; input_tokens: number; output_tokens: number; cost_usd: number | null };
  attachments: StoredFile[];
};

/** A recording: the audio of an upload, or speech a model made, kept as mono FLAC (`url`
 * serves it, with Range). `transcripts` counts the transcripts made of it. */
export type Recording = {
  id: string;
  name: string;
  file_id: string;
  source: "upload" | "speech";
  duration_s: number;
  sample_rate: number;
  bytes: number;
  created_by: string | null;
  created_at: string;
  url: string;
  content_type: string;
  transcripts: number;
};

/** Loudness per bar, 0–1, over the whole recording. */
export type Waveform = { duration_s: number; peaks: number[] };

/** A transcript whose job stopped part-way reads `failed` and is `resumable`. */
export type TranscriptStatus = "queued" | "running" | "completed" | "failed";

/** A word or a segment, in seconds from the start of the recording. */
export type TimedText = { text: string; start: number; end: number };

export type TranscriptSummary = {
  id: string;
  recording_id: string;
  provider_id: string;
  provider_name: string;
  model: string;
  language: string | null;
  status: TranscriptStatus;
  error: string | null;
  job_id: string | null;
  job_status: Job["status"] | null;
  progress: JobProgress | null;
  resumable: boolean;
  /** The first 300 characters in a list; all of it in a transcript's detail (null until done). */
  text: string | null;
  created_by: string | null;
  created_at: string;
  finished_at: string | null;
};

/** `words` is empty when the model gives no times (only Whisper models do). */
export type Transcript = TranscriptSummary & { words: TimedText[]; segments: TimedText[]; usage: JobUsage | null };

export type TranscriptionCreate = { provider_id: string; model: string; language?: string };

export type SpeechCreate = { provider_id: string; model: string; text: string; voice: string; instructions?: string };

/** What a speech request was billed for (only what isn't zero). */
export type MediaUsage = Partial<
  Record<
    | "input_tokens"
    | "output_tokens"
    | "cache_read_tokens"
    | "cache_write_tokens"
    | "input_audio_tokens"
    | "output_audio_tokens"
    | "input_image_tokens"
    | "audio_seconds"
    | "characters",
    number
  >
>;

/** POST /audio/speech: the speech, kept as a recording. */
export type SpeechResult = {
  recording: Recording;
  usage: MediaUsage;
  cost_usd: number | null;
  latency_ms: number;
  model: string;
  provider: string;
  call_ids: string[];
};
