/** Audio's query/mutation hooks. One place for its keys, endpoints and cache updates. */
import { useMutation, useQuery } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { del, get, getPage, post, upload } from "../../lib/api";
import { notify } from "../../lib/notify";
import { keys, queryClient } from "../../lib/query";
import type {
  Recording,
  SpeechCreate,
  SpeechResult,
  Transcript,
  TranscriptionCreate,
  TranscriptStatus,
  TranscriptSummary,
  Waveform,
} from "./types";

const audioKeys = {
  recordings: ["recordings"] as const,
  // Under recordings, apart from each recording's own keys (["recordings", id]).
  recordingPages: ["recordings", "pages"] as const,
  recording: (id: string) => ["recordings", id] as const,
  recordingTranscripts: (id: string) => ["recordings", id, "transcripts"] as const,
  waveform: (id: string, buckets: number) => ["waveform", id, buckets] as const,
  transcript: (id: string) => ["transcript", id] as const,
};

// ── reads ───────────────────────────────────────────────────────────────────

// The worker moves a queued or running transcript on; nothing else changes it.
const moving = (status: TranscriptStatus | undefined) => status === "queued" || status === "running";

/** A page of recordings, newest first, and how many there are. */
export const useRecordings = (page: { limit: number; offset: number }) =>
  useQuery({
    queryKey: [...audioKeys.recordingPages, page],
    queryFn: () =>
      getPage<Recording>(`/audio/recordings?${new URLSearchParams({ limit: String(page.limit), offset: String(page.offset) })}`),
    placeholderData: (previous) => previous,
  });
export const useRecording = (id: string) =>
  useQuery({ queryKey: audioKeys.recording(id), queryFn: () => get<Recording>(`/audio/recordings/${encodeURIComponent(id)}`), enabled: !!id });
/** A recording's audio never changes, so neither does its waveform. */
export const useWaveform = (id: string, buckets = 200) =>
  useQuery({
    queryKey: audioKeys.waveform(id, buckets),
    queryFn: () => get<Waveform>(`/audio/recordings/${encodeURIComponent(id)}/waveform?buckets=${buckets}`),
    enabled: !!id,
    staleTime: Infinity,
  });

export const useTranscripts = (recordingId: string) =>
  useQuery({
    queryKey: audioKeys.recordingTranscripts(recordingId),
    queryFn: () => get<TranscriptSummary[]>(`/audio/recordings/${encodeURIComponent(recordingId)}/transcriptions`),
    enabled: !!recordingId,
    refetchInterval: (query) => (query.state.data?.some((t) => moving(t.status)) ? 1500 : false),
  });
export const useTranscript = (id: string) =>
  useQuery({
    queryKey: audioKeys.transcript(id),
    queryFn: () => get<Transcript>(`/audio/transcriptions/${encodeURIComponent(id)}`),
    enabled: !!id,
    refetchInterval: (query) => (moving(query.state.data?.status) ? 1500 : false),
  });

// ── writes ──────────────────────────────────────────────────────────────────

/** Keep an audio or video file's audio as a recording. Use `mutateAsync` per file: a
 * per-call `onSuccess` of `mutate` fires for the last call only. */
export function useUploadRecording() {
  return useMutation({
    mutationFn: (file: File) => upload<Recording>(`/uploads/recordings?${new URLSearchParams({ name: file.name })}`, file),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: audioKeys.recordingPages }),
  });
}

/** Their transcripts go with them, and their jobs still queued or running are cancelled. Their
 * cached details stay, so a drawer showing one can close without asking for it again. */
export function useDeleteRecordings() {
  return useMutation({
    mutationFn: (ids: readonly string[]) => Promise.all(ids.map((id) => del(`/audio/recordings/${encodeURIComponent(id)}`))),
    onSuccess: (_, ids) => notify.success(ids.length === 1 ? "Recording deleted" : `Deleted ${ids.length} recordings`),
    // Some may have gone before one failed: the list and the jobs follow either way.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: audioKeys.recordingPages });
      void queryClient.invalidateQueries({ queryKey: keys.jobs });
    },
  });
}

const setTranscript = (transcript: Transcript) => {
  queryClient.setQueryData(audioKeys.transcript(transcript.id), transcript);
  void queryClient.invalidateQueries({ queryKey: audioKeys.recordingTranscripts(transcript.recording_id) });
  void queryClient.invalidateQueries({ queryKey: keys.jobs });
};

export function useTranscribe(recordingId: string) {
  return useMutation({
    mutationFn: (body: TranscriptionCreate) =>
      post<Transcript>(`/audio/recordings/${encodeURIComponent(recordingId)}/transcriptions`, body),
    onSuccess: (transcript) => {
      setTranscript(transcript);
      void queryClient.invalidateQueries({ queryKey: audioKeys.recordingPages }); // its transcript count
      void queryClient.invalidateQueries({ queryKey: audioKeys.recording(recordingId), exact: true });
      notify.info("Queued for the worker");
    },
  });
}

/** Requeue a transcription whose job stopped part-way: it carries on after the parts it finished.
 * A 409 (it has moved on meanwhile) reloads it. */
export function useResumeTranscript(id: string) {
  return useMutation({
    mutationFn: () => post<Transcript>(`/audio/transcriptions/${encodeURIComponent(id)}/resume`),
    onSuccess: (transcript) => {
      setTranscript(transcript);
      notify.info("Queued again");
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: audioKeys.transcript(id) }),
  });
}

/** Speech made while the request waits, kept as a recording. Silent (the page shows the
 * error); `stop()` aborts the request, which stops it on the server. */
export function useSpeak() {
  const controller = useRef<AbortController | null>(null);
  const mutation = useMutation({
    meta: { silent: true },
    mutationFn: (body: SpeechCreate) => {
      controller.current?.abort();
      const current = new AbortController();
      controller.current = current;
      return post<SpeechResult>("/audio/speech", body, current.signal);
    },
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: audioKeys.recordingPages }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["usage"] });
      void queryClient.invalidateQueries({ queryKey: ["calls"] });
    },
  });
  const stop = useCallback(() => controller.current?.abort(), []);
  const stopped = mutation.error instanceof DOMException && mutation.error.name === "AbortError";
  return { ...mutation, stop, stopped };
}
