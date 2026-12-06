/** Query/mutation hooks. One place for keys, endpoints and cache updates. */
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { flushSync } from "react-dom";
import { ApiError, del, get, post, put, upload } from "./api";
import { notify } from "./notify";
import { keys, queryClient } from "./query";
import { withTransition } from "./theme";
import type {
  Agent,
  AgentCreate,
  AgentRunDetail,
  AgentRunStatus,
  AgentRunSummary,
  AgentSettings,
  AgentSummary,
  AgentTool,
  Health,
  Job,
  LlmCall,
  LlmCallDetail,
  ModelsResponse,
  PlaygroundChat,
  PlaygroundReply,
  PlaygroundTool,
  ProbeResult,
  PromptDetail,
  PromptSummary,
  PromptVersion,
  Provider,
  Recording,
  RunInput,
  RunResult,
  SpeechCreate,
  SpeechResult,
  StoredFile,
  Transcript,
  TranscriptionCreate,
  TranscriptStatus,
  TranscriptSummary,
  UsageSummary,
  Waveform,
  WorkerStatus,
  WorkspaceSettings,
} from "./types";

// ── reads ───────────────────────────────────────────────────────────────────

/** Polled: the header shows whether a worker is online. */
export const useHealth = () =>
  useQuery({ queryKey: keys.health, queryFn: () => get<Health>("/health"), refetchInterval: 15_000 });
export const useProviders = () => useQuery({ queryKey: keys.providers, queryFn: () => get<Provider[]>("/providers") });
export const usePrompts = () => useQuery({ queryKey: keys.prompts, queryFn: () => get<PromptSummary[]>("/prompts") });
export const usePrompt = (key: string) =>
  useQuery({
    queryKey: keys.prompt(key),
    queryFn: () => get<PromptDetail>(`/prompts/${encodeURIComponent(key)}`),
    enabled: !!key,
  });
/** `provider` (an id) narrows every figure to the calls made through it; "" = all. */
export const useUsage = (days: number, provider = "", capability = "") =>
  useQuery({
    queryKey: keys.usage(days, provider, capability),
    queryFn: () =>
      get<UsageSummary>(
        `/usage/summary?${new URLSearchParams({ days: String(days), ...(provider ? { provider } : {}), ...(capability ? { capability } : {}) })}`,
      ),
    placeholderData: (previous) => previous,
  });
export const useCalls = (filters: { prompt?: string; provider?: string; status?: string; capability?: string; limit?: number }) => {
  const params = new URLSearchParams(
    Object.entries({ limit: "50", ...filters }).filter(([, v]) => v !== undefined && v !== "") as [string, string][],
  );
  return useQuery({
    queryKey: keys.calls(Object.fromEntries(params)),
    queryFn: () => get<LlmCall[]>(`/usage/calls?${params}`),
    placeholderData: (previous) => previous,
  });
};
export const useCall = (id: string | null) =>
  useQuery({ queryKey: keys.call(id ?? ""), queryFn: () => get<LlmCallDetail>(`/usage/calls/${id}`), enabled: !!id });
export const useModels = (catalog: string, q: string) =>
  useQuery({
    queryKey: keys.models(catalog, q),
    queryFn: () => get<ModelsResponse>(`/models?${new URLSearchParams({ catalog, q, limit: "200" })}`),
    placeholderData: (previous) => previous,
  });
export const useJobs = () =>
  useQuery({
    queryKey: keys.jobs,
    queryFn: () => get<{ worker: WorkerStatus; jobs: Job[] }>("/jobs"),
    refetchInterval: (query) =>
      query.state.data?.jobs.some((j) => j.status === "queued" || j.status === "running" || j.stopping) ? 1500 : 15_000,
  });

// The worker moves a queued or running agent run on; nothing else changes it.
const moving = (status: AgentRunStatus | undefined) => status === "queued" || status === "running";

export const useAgents = () => useQuery({ queryKey: keys.agents, queryFn: () => get<AgentSummary[]>("/agents") });
export const useAgentTools = () =>
  useQuery({ queryKey: keys.agentTools, queryFn: () => get<AgentTool[]>("/agents/tools"), staleTime: Infinity });
export const useAgent = (id: string) =>
  useQuery({ queryKey: keys.agent(id), queryFn: () => get<Agent>(`/agents/${encodeURIComponent(id)}`), enabled: !!id });
/** The latest 50, polled while any of them is queued or running. */
export const useAgentRuns = (agentId: string) =>
  useQuery({
    queryKey: keys.agentRuns(agentId),
    queryFn: () => get<AgentRunSummary[]>(`/agents/${encodeURIComponent(agentId)}/runs?limit=50`),
    enabled: !!agentId,
    refetchInterval: (query) => (query.state.data?.some((run) => moving(run.status)) ? 1500 : false),
  });
/** Polled while queued or running. A waiting run stays as it is until a person decides. */
export const useAgentRun = (runId: string) =>
  useQuery({
    queryKey: keys.agentRun(runId),
    queryFn: () => get<AgentRunDetail>(`/agent-runs/${encodeURIComponent(runId)}`),
    enabled: !!runId,
    refetchInterval: (query) => (moving(query.state.data?.status) ? 1500 : false),
  });

export const RECORDINGS_PAGE = 50;

/** Newest first, RECORDINGS_PAGE at a time: `fetchNextPage` loads the ones before the last. */
export const useRecordings = () =>
  useInfiniteQuery({
    queryKey: keys.recordings,
    queryFn: ({ pageParam }) =>
      get<Recording[]>(`/audio/recordings?${new URLSearchParams({ limit: String(RECORDINGS_PAGE), ...(pageParam ? { before: pageParam } : {}) })}`),
    initialPageParam: "",
    getNextPageParam: (page) => (page.length < RECORDINGS_PAGE ? undefined : page[page.length - 1].created_at),
  });
export const useRecording = (id: string) =>
  useQuery({ queryKey: keys.recording(id), queryFn: () => get<Recording>(`/audio/recordings/${encodeURIComponent(id)}`), enabled: !!id });
/** A recording's audio never changes, so neither does its waveform. */
export const useWaveform = (id: string, buckets = 200) =>
  useQuery({
    queryKey: keys.waveform(id, buckets),
    queryFn: () => get<Waveform>(`/audio/recordings/${encodeURIComponent(id)}/waveform?buckets=${buckets}`),
    enabled: !!id,
    staleTime: Infinity,
  });

// The worker moves a queued or running transcript on; nothing else changes it.
const transcribing = (status: TranscriptStatus | undefined) => status === "queued" || status === "running";

/** Newest first, polled while any of them is queued or running. */
export const useTranscripts = (recordingId: string) =>
  useQuery({
    queryKey: keys.recordingTranscripts(recordingId),
    queryFn: () => get<TranscriptSummary[]>(`/audio/recordings/${encodeURIComponent(recordingId)}/transcriptions`),
    enabled: !!recordingId,
    refetchInterval: (query) => (query.state.data?.some((t) => transcribing(t.status)) ? 1500 : false),
  });
/** Polled while queued or running. */
export const useTranscript = (id: string) =>
  useQuery({
    queryKey: keys.transcript(id),
    queryFn: () => get<Transcript>(`/audio/transcriptions/${encodeURIComponent(id)}`),
    enabled: !!id,
    refetchInterval: (query) => (transcribing(query.state.data?.status) ? 1500 : false),
  });

// The last settings this browser saw, so the shell paints in the right layout before
// /settings answers. Only a hint: the server's copy wins.
const SETTINGS_HINT = "fstack-starter:settings";

function settingsHint(): WorkspaceSettings | undefined {
  try {
    const raw = localStorage.getItem(SETTINGS_HINT);
    return raw ? (JSON.parse(raw) as WorkspaceSettings) : undefined;
  } catch {
    return undefined;
  }
}

function rememberSettings(settings: WorkspaceSettings) {
  try {
    localStorage.setItem(SETTINGS_HINT, JSON.stringify(settings));
  } catch {
    /* private mode */
  }
}

export const useSettings = () =>
  useQuery({
    queryKey: keys.settings,
    queryFn: async () => {
      const settings = await get<WorkspaceSettings>("/settings");
      rememberSettings(settings);
      return settings;
    },
    placeholderData: settingsHint,
    staleTime: 60_000,
  });

// ── writes ──────────────────────────────────────────────────────────────────

/** Save workspace settings. The UI follows at once (cross-faded), and rolls back on error. */
export function useSaveSettings() {
  return useMutation({
    mutationFn: (body: Partial<WorkspaceSettings>) => put<WorkspaceSettings>("/settings", body),
    onMutate: async (body) => {
      await queryClient.cancelQueries({ queryKey: keys.settings });
      const previous = queryClient.getQueryData<WorkspaceSettings>(keys.settings);
      if (previous) {
        withTransition(() => flushSync(() => queryClient.setQueryData(keys.settings, { ...previous, ...body })));
      }
      return { previous };
    },
    onError: (_error, _body, context) => {
      if (context?.previous) queryClient.setQueryData(keys.settings, context.previous);
    },
    onSuccess: (settings) => {
      queryClient.setQueryData(keys.settings, settings);
      rememberSettings(settings);
      notify.success("Saved for everyone in this workspace");
    },
  });
}

export type ProviderInput = Omit<
  Provider,
  | "id"
  | "revision"
  | "secret_configured"
  | "secret_hint"
  | "last_tested_at"
  | "last_test_ok"
  | "last_test_ms"
  | "last_test_message"
  | "updated_at"
  | "media_models"
  | "media_support"
> & { api_key?: string; aws_access_key_id?: string; aws_secret_access_key?: string };

const refreshConfig = () => void queryClient.invalidateQueries({ queryKey: keys.providers });

export function useSaveProvider() {
  return useMutation({
    mutationFn: ({ id, revision, ...body }: ProviderInput & { id?: string; revision?: number }) =>
      id ? put<Provider>(`/providers/${id}`, { ...body, revision }) : post<Provider>("/providers", body),
    onSuccess: (provider, vars) => {
      refreshConfig();
      void queryClient.invalidateQueries({ queryKey: ["models"] }); // its catalog's prices load on save
      notify.success(vars.id ? `Saved ${provider.name}` : `Added ${provider.name}`);
    },
  });
}

export function useDeleteProvider() {
  return useMutation({
    mutationFn: (id: string) => del(`/providers/${id}`),
    onSuccess: () => {
      refreshConfig();
      notify.success("Provider removed");
    },
  });
}

export function useProbe() {
  return useMutation({
    meta: { silent: true },
    mutationFn: (body: ProviderInput & { provider_id?: string; model?: string }) => post<ProbeResult>("/providers/probe", body),
    onSuccess: (result, vars) => {
      if (vars.provider_id) void queryClient.invalidateQueries({ queryKey: keys.providers });
      if (result.ok) notify.success(result.message);
      else notify.error(result.message);
    },
  });
}

/**
 * Run a prompt (POST /runs). The API already retries failures the provider never
 * processed (`retries`, default 2). On top of that:
 * - `stop()` aborts the request; the server then starts no new provider request or
 *   retry (one already sent finishes and is recorded — it may be billed);
 * - `retry()` sends the last input again;
 * - `stopped` is true when the last run ended because of `stop()`.
 */
export function useRun() {
  const controller = useRef<AbortController | null>(null);
  const last = useRef<RunInput | null>(null);
  const mutation = useMutation({
    meta: { silent: true },
    mutationFn: (body: RunInput) => {
      controller.current?.abort();
      const current = new AbortController();
      controller.current = current;
      last.current = body;
      return post<RunResult>("/runs", body, current.signal);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["usage"] });
      void queryClient.invalidateQueries({ queryKey: ["calls"] });
    },
  });
  const { mutate } = mutation;
  const stop = useCallback(() => controller.current?.abort(), []);
  const retry = useCallback(() => {
    if (last.current) mutate(last.current);
  }, [mutate]);
  const stopped = mutation.error instanceof DOMException && mutation.error.name === "AbortError";
  return { ...mutation, stop, retry, stopped };
}

export const usePlaygroundTools = () =>
  useQuery({ queryKey: ["playground-tools"], queryFn: () => get<PlaygroundTool[]>("/playground/tools"), staleTime: Infinity });

/** One Playground turn: the whole conversation goes each time. Like `useRun`: silent (the
 * page shows the error), `stop()` aborts the request, which stops the turn on the server. */
export function usePlaygroundChat() {
  const controller = useRef<AbortController | null>(null);
  const mutation = useMutation({
    meta: { silent: true },
    mutationFn: (body: PlaygroundChat) => {
      controller.current?.abort();
      const current = new AbortController();
      controller.current = current;
      return post<PlaygroundReply>("/playground/chat", body, current.signal);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["usage"] });
      void queryClient.invalidateQueries({ queryKey: ["calls"] });
    },
  });
  const stop = useCallback(() => controller.current?.abort(), []);
  const stopped = mutation.error instanceof DOMException && mutation.error.name === "AbortError";
  return { ...mutation, stop, stopped };
}

/** Upload an image to send with a message (raw body; the server checks its bytes). */
export function useAttach() {
  return useMutation({
    mutationFn: (file: File) => upload<StoredFile>(`/uploads/attachments?${new URLSearchParams({ name: file.name })}`, file),
  });
}

export function useCancelJob() {
  return useMutation({
    mutationFn: (id: string) => post<Job>(`/jobs/${id}/cancel`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.jobs });
      notify.info("Job cancelled");
    },
  });
}

/** A new job with the same payload and priority. */
export function useRetryJob() {
  return useMutation({
    mutationFn: (id: string) => post<Job>(`/jobs/${id}/retry`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.jobs });
      notify.info("Queued again");
    },
  });
}

/** The same job queued again: its id, calls and attempt count carry on, so resumable work picks up where it stopped. */
export function useRequeueJob() {
  return useMutation({
    mutationFn: (id: string) => post<Job>(`/jobs/${id}/requeue`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.jobs });
      notify.info("Queued again");
    },
  });
}

export function useClearUsage() {
  return useMutation({
    mutationFn: () => del<{ deleted: number }>("/usage/calls"),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["usage"] });
      void queryClient.invalidateQueries({ queryKey: ["calls"] });
      void queryClient.invalidateQueries({ queryKey: keys.prompts }); // per-version call counts
      notify.success(`Cleared ${result.deleted.toLocaleString()} calls`);
    },
  });
}

export function useDeletePrompt(key: string) {
  return useMutation({
    mutationFn: () => del(`/prompts/${encodeURIComponent(key)}`),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: keys.prompt(key) });
      void queryClient.invalidateQueries({ queryKey: keys.prompts, exact: true });
      notify.success(`Deleted ${key}`);
    },
  });
}

export function useEnqueue() {
  return useMutation({
    mutationFn: (body: { kind: string; payload: Record<string, unknown> }) => post<Job>("/jobs", body),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.jobs });
      notify.info("Queued for the worker");
    },
  });
}

const setPrompt = (prompt: PromptDetail) => {
  queryClient.setQueryData(keys.prompt(prompt.key), prompt);
  void queryClient.invalidateQueries({ queryKey: keys.prompts, exact: true });
};

export function useCreatePrompt() {
  return useMutation({
    mutationFn: (body: { key: string; name: string; description: string; system: string; user_template: string }) =>
      post<PromptDetail>("/prompts", body),
    onSuccess: setPrompt,
  });
}

export function useStartDraft(key: string) {
  return useMutation({
    mutationFn: (fromVersionId?: string) => post<PromptDetail>(`/prompts/${key}/draft`, { from_version_id: fromVersionId ?? null }),
    onSuccess: setPrompt,
  });
}

export function useSaveDraft(key: string) {
  return useMutation({
    meta: { silent: true },
    mutationFn: (body: { system: string; user_template: string; note: string; revision: number }) =>
      put<PromptVersion>(`/prompts/${key}/draft`, body),
  });
}

export function useDiscardDraft(key: string) {
  return useMutation({
    mutationFn: () => del(`/prompts/${key}/draft`),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.prompt(key) }),
  });
}

export function usePublish(key: string) {
  return useMutation({
    mutationFn: (body: { revision: number; note: string; activate: boolean }) => post<PromptDetail>(`/prompts/${key}/draft/publish`, body),
    onSuccess: (prompt) => {
      setPrompt(prompt);
      const v = prompt.versions.find((x) => x.status === "published" && x.id === prompt.active_version_id);
      notify.success(v ? `Published v${v.version}` : "Published");
    },
  });
}

export function useActivate(key: string) {
  return useMutation({
    mutationFn: (versionId: string) => post<PromptDetail>(`/prompts/${key}/activate`, { version_id: versionId }),
    onSuccess: (prompt) => {
      setPrompt(prompt);
      const v = prompt.versions.find((x) => x.id === prompt.active_version_id);
      notify.success(`v${v?.version} is now active`);
    },
  });
}

const setAgent = (agent: Agent) => {
  queryClient.setQueryData(keys.agent(agent.id), agent);
  void queryClient.invalidateQueries({ queryKey: keys.agents, exact: true });
};

export function useCreateAgent() {
  return useMutation({
    mutationFn: (body: AgentCreate) => post<Agent>("/agents", body),
    onSuccess: (agent) => {
      setAgent(agent);
      void queryClient.invalidateQueries({ queryKey: keys.prompts, exact: true }); // its instructions are a new prompt
      notify.success(`Created ${agent.name}`);
    },
  });
}

/** Silent: the form's SaveBar says what went wrong. A conflict (409: someone saved first)
 * reloads the agent, so Discard starts again from what is saved now. */
export function useSaveAgent(id: string) {
  return useMutation({
    meta: { silent: true },
    mutationFn: (body: AgentSettings & { revision: number }) => put<Agent>(`/agents/${encodeURIComponent(id)}`, body),
    onSuccess: (agent) => {
      setAgent(agent);
      notify.success(`Saved ${agent.name}`);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) void queryClient.invalidateQueries({ queryKey: keys.agent(id), exact: true });
    },
  });
}

/** Its runs stay (Usage keeps their calls); its prompt stays in Prompts. */
export function useDeleteAgent(id: string) {
  return useMutation({
    mutationFn: () => del(`/agents/${encodeURIComponent(id)}`),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: keys.agent(id) });
      void queryClient.invalidateQueries({ queryKey: keys.agents, exact: true });
      notify.success("Agent deleted");
    },
  });
}

const setRun = (run: AgentRunDetail) => {
  queryClient.setQueryData(keys.agentRun(run.id), run);
  void queryClient.invalidateQueries({ queryKey: keys.agentRuns(run.agent_id) });
  void queryClient.invalidateQueries({ queryKey: keys.jobs });
};

/** Queue a run on an input and its images (ids from `useAttach`); the worker carries it on. */
export function useStartAgentRun(agentId: string) {
  return useMutation({
    mutationFn: (body: { input: string; attachments: string[] }) =>
      post<AgentRunDetail>(`/agents/${encodeURIComponent(agentId)}/runs`, body),
    onSuccess: (run) => {
      setRun(run);
      void queryClient.invalidateQueries({ queryKey: keys.agents, exact: true }); // its run count
    },
  });
}

// Decide, resume and cancel answer 409 when the run has moved on (another tab, the worker):
// the error says so, and the run reloads to show where it is.
const reloadRun = (runId: string) => void queryClient.invalidateQueries({ queryKey: keys.agentRun(runId) });

/** Approve or reject the call a waiting run asks about; the run is queued to carry on. */
export function useDecideAgentRun(runId: string) {
  return useMutation({
    mutationFn: (decision: "approved" | "rejected") =>
      post<AgentRunDetail>(`/agent-runs/${encodeURIComponent(runId)}/decision`, { decision }),
    onSuccess: setRun,
    onError: () => reloadRun(runId),
  });
}

/** Requeue a run whose job stopped part-way: it replays its journal and carries on. */
export function useResumeAgentRun(runId: string) {
  return useMutation({
    mutationFn: () => post<AgentRunDetail>(`/agent-runs/${encodeURIComponent(runId)}/resume`),
    onSuccess: (run) => {
      setRun(run);
      notify.info("Queued again");
    },
    onError: () => reloadRun(runId),
  });
}

export function useCancelAgentRun(runId: string) {
  return useMutation({
    mutationFn: () => post<AgentRunDetail>(`/agent-runs/${encodeURIComponent(runId)}/cancel`),
    onSuccess: (run) => {
      setRun(run);
      notify.info("Run cancelled");
    },
    onError: () => reloadRun(runId),
  });
}

/** Keep an audio or video file's audio as a recording. Use `mutateAsync` per file: a
 * per-call `onSuccess` of `mutate` fires for the last call only. */
export function useUploadRecording() {
  return useMutation({
    mutationFn: (file: File) => upload<Recording>(`/uploads/recordings?${new URLSearchParams({ name: file.name })}`, file),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.recordings, exact: true }),
  });
}

/** Its transcripts go with it, and their jobs still queued or running are cancelled. Its
 * cached detail stays, so a drawer showing it can close without asking for it again. */
export function useDeleteRecording() {
  return useMutation({
    mutationFn: (id: string) => del(`/audio/recordings/${encodeURIComponent(id)}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.recordings, exact: true });
      void queryClient.invalidateQueries({ queryKey: keys.jobs });
      notify.success("Recording deleted");
    },
  });
}

const setTranscript = (transcript: Transcript) => {
  queryClient.setQueryData(keys.transcript(transcript.id), transcript);
  void queryClient.invalidateQueries({ queryKey: keys.recordingTranscripts(transcript.recording_id) });
  void queryClient.invalidateQueries({ queryKey: keys.jobs });
};

/** Queue a transcription of a recording; the worker makes it. */
export function useTranscribe(recordingId: string) {
  return useMutation({
    mutationFn: (body: TranscriptionCreate) =>
      post<Transcript>(`/audio/recordings/${encodeURIComponent(recordingId)}/transcriptions`, body),
    onSuccess: (transcript) => {
      setTranscript(transcript);
      void queryClient.invalidateQueries({ queryKey: keys.recordings, exact: true }); // its transcript count
      void queryClient.invalidateQueries({ queryKey: keys.recording(recordingId), exact: true });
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
    onError: () => void queryClient.invalidateQueries({ queryKey: keys.transcript(id) }),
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
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.recordings, exact: true }),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["usage"] });
      void queryClient.invalidateQueries({ queryKey: ["calls"] });
    },
  });
  const stop = useCallback(() => controller.current?.abort(), []);
  const stopped = mutation.error instanceof DOMException && mutation.error.name === "AbortError";
  return { ...mutation, stop, stopped };
}

export function useSyncPrices() {
  return useMutation({
    mutationFn: () => post<{ models: number; catalogs: number }>("/models/sync"),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["models"] });
      notify.success(`${result.models.toLocaleString()} models synced`);
    },
  });
}
