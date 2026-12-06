import type { Job, JobProgress } from "../../lib/types";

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

export type SpeechResult = {
  recording: Recording;
  usage: MediaUsage;
  cost_usd: number | null;
  latency_ms: number;
  model: string;
  provider: string;
  call_ids: string[];
};
