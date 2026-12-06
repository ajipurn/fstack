import type { Job, Provider, ProviderKind, Recording, TranscriptStatus } from "../../lib/types";
import type { Tone } from "../../ui";

/** What a browser calls the audio and video files the API keeps (it checks their bytes). */
export const AUDIO_TYPES = [
  "audio/flac",
  "audio/x-flac",
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/x-wav",
  "audio/wave",
  "audio/vnd.wave",
  "audio/ogg",
  "audio/opus",
  "audio/webm",
  "audio/mp4",
  "audio/x-m4a",
  "audio/m4a",
  "audio/aac",
  "video/mp4",
  "video/quicktime",
  "video/webm",
];

export const SOURCE: Record<Recording["source"], string> = { upload: "Upload", speech: "Speech" };

/** The provider, model and language last picked to transcribe with. */
export type TranscribeForm = { provider: string; model: string; language: string };

/** What the Speech form holds; `otherVoice` is a typed voice instead of a known one. */
export type SpeechForm = { provider: string; model: string; voice: string; otherVoice: boolean; instructions: string; text: string };

export const EMPTY_SPEECH: SpeechForm = { provider: "", model: "", voice: "", otherVoice: false, instructions: "", text: "" };

/** The API's longest speech text. */
export const MAX_SPEECH = 4096;

/** The voices each provider kind's speech models know; others can still be typed. */
export const VOICES: Partial<Record<ProviderKind, string[]>> = {
  openai: ["alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer", "verse"],
  google: ["Kore", "Puck", "Charon", "Fenrir", "Aoede", "Leda", "Orus", "Zephyr"],
};

export const voicesFor = (kind: ProviderKind | undefined): string[] => (kind && VOICES[kind]) || [];

/** Providers that can do it, enabled ones only. */
export const capable = (providers: Provider[] | undefined, capability: "transcribe" | "speech"): Provider[] =>
  (providers ?? []).filter((p) => p.enabled && p.media_support[capability] === null);

/** ISO 639-1 (en, pt…), optionally with a region: what the API takes. */
export const validLanguage = (language: string) => /^[A-Za-z]{2,3}([-_][A-Za-z0-9]{2,8})?$/.test(language);

const TRANSCRIPT_STATUS: Record<TranscriptStatus, { label: string; tone: Tone }> = {
  queued: { label: "Queued", tone: "neutral" },
  running: { label: "Transcribing", tone: "info" },
  completed: { label: "Completed", tone: "ok" },
  failed: { label: "Failed", tone: "danger" },
};

/** How a transcript's status reads. One whose job was interrupted or cancelled reads as that. */
export function transcriptStatus(status: string, job: Job["status"] | null): { label: string; tone: Tone } {
  if (status === "failed" && job === "interrupted") return { label: "Interrupted", tone: "warn" };
  if (status === "failed" && job === "cancelled") return { label: "Cancelled", tone: "neutral" };
  return TRANSCRIPT_STATUS[status as TranscriptStatus] ?? { label: status, tone: "neutral" };
}

/** The worker is carrying it on. */
export const isTranscribing = (status: string) => status === "queued" || status === "running";

/** The recorder's format, the browser's first pick of these (Safari records MP4). */
export function recorderType(supported: (type: string) => boolean): string | undefined {
  return ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"].find(supported);
}

/** A file name for a microphone recording made at `at`: "Microphone 2026-12-06 18.40.webm". */
export function recordingName(at: Date, type: string): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  const base = type.split(";")[0];
  const extension = base === "audio/mp4" ? "m4a" : base === "audio/ogg" ? "ogg" : "webm";
  return `Microphone ${day} ${pad(at.getHours())}.${pad(at.getMinutes())}.${extension}`;
}

/** Why the microphone can't be used, from what `getUserMedia` (or its absence) said. */
export function microphoneProblem(error: unknown): string {
  const name = error instanceof DOMException || error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Microphone access was refused. Allow it in the browser's site settings, then try again.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone was found.";
  if (name === "NotReadableError") return "The microphone is in use by another app.";
  if (name === "NotSupportedError") return "This browser can't record audio here. Upload a file instead.";
  return "The microphone couldn't be started.";
}
