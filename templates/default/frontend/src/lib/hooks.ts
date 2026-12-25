/** Shared query/mutation hooks; a feature's own live in features/<m>/hooks.ts. */
import { useMutation, useQueries, useQuery } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { flushSync } from "react-dom";
import { del, get, getPage, post, put, upload } from "./api";
import { notify } from "./notify";
import { keys, queryClient } from "./query";
import { withTransition } from "./theme";
import type {
  DayRange,
  Health,
  Job,
  ListedJob,
  LlmCall,
  LlmCallDetail,
  ModelsResponse,
  PriceKey,
  ProbeResult,
  PromptDetail,
  PromptSummary,
  PromptVersion,
  Provider,
  ProviderModel,
  RunInput,
  RunResult,
  StoredFile,
  UsageSummary,
  WorkerStatus,
  WorkspaceSettings,
} from "./types";

// ── reads ───────────────────────────────────────────────────────────────────

/** Polled: the header shows whether a worker is online. */
export const useHealth = () =>
  useQuery({ queryKey: keys.health, queryFn: () => get<Health>("/health"), refetchInterval: 15_000 });
export const useProviders = () => useQuery({ queryKey: keys.providers, queryFn: () => get<Provider[]>("/providers") });
const providerModels = (id: string) => ({
  queryKey: keys.providerModels(id),
  queryFn: () => get<ProviderModel[]>(`/providers/${encodeURIComponent(id)}/models`),
});
const dataOf = <T,>(results: { data?: T }[]) => results.map((r) => r.data);
/** Each provider's models with their catalog facts, in the order of `ids`; one still loading
 *  is undefined. */
export const useProvidersModels = (ids: string[]) =>
  useQueries({ queries: ids.map(providerModels), combine: dataOf<ProviderModel[]> });
export const usePrompts = (enabled = true) =>
  useQuery({ queryKey: keys.prompts, queryFn: () => get<PromptSummary[]>("/prompts"), enabled });
export const usePrompt = (key: string) =>
  useQuery({
    queryKey: keys.prompt(key),
    queryFn: () => get<PromptDetail>(`/prompts/${encodeURIComponent(key)}`),
    enabled: !!key,
  });
/** The last `period` days, or a range of whole days. `provider` (an id) narrows every figure to the calls made through it; "" = all. */
export const useUsage = (period: number | DayRange, provider = "", capability = "") =>
  useQuery({
    queryKey: keys.usage(period, provider, capability),
    queryFn: () =>
      get<UsageSummary>(
        `/usage/summary?${new URLSearchParams({
          ...(typeof period === "number" ? { days: String(period) } : period),
          ...(provider ? { provider } : {}),
          ...(capability ? { capability } : {}),
        })}`,
      ),
    placeholderData: (previous) => previous,
  });
/** A page of the request log, newest first (`limit` from `offset`), and how many match. */
export const useCalls = (filters: {
  prompt?: string;
  provider?: string;
  status?: string;
  capability?: string;
  /** YYYY-MM-DD, both included: the calls made on those days and between them, in the
   *  workspace's time zone. */
  since?: string;
  until?: string;
  limit?: number;
  offset?: number;
}) => {
  const params = new URLSearchParams(
    Object.entries({ limit: 50, ...filters })
      .filter(([, v]) => v !== undefined && v !== "")
      .map(([k, v]) => [k, String(v)]),
  );
  return useQuery({
    queryKey: keys.calls(Object.fromEntries(params)),
    queryFn: () => getPage<LlmCall>(`/usage/calls?${params}`),
    placeholderData: (previous) => previous,
  });
};
export const useCall = (id: string | null) =>
  useQuery({ queryKey: keys.call(id ?? ""), queryFn: () => get<LlmCallDetail>(`/usage/calls/${id}`), enabled: !!id });
/** The price catalog, or with `deleted` the models deleted from it. */
export const useModels = (catalog: string, q: string, deleted = false) =>
  useQuery({
    queryKey: keys.models(catalog, q, deleted),
    queryFn: () =>
      get<ModelsResponse>(`/models?${new URLSearchParams({ catalog, q, limit: "5000", ...(deleted ? { deleted: "true" } : {}) })}`),
    placeholderData: (previous) => previous,
  });
/** The worker, and a page of background jobs newest first (`limit` from `offset` of `total`),
 *  each without its payload and result (`GET /jobs/{id}` has them). */
export const useJobs = (page: { limit: number; offset: number } = { limit: 30, offset: 0 }) =>
  useQuery({
    queryKey: [...keys.jobs, page],
    queryFn: () =>
      get<{ worker: WorkerStatus; jobs: ListedJob[]; total: number }>(
        `/jobs?${new URLSearchParams({ limit: String(page.limit), offset: String(page.offset), brief: "true" })}`,
      ),
    placeholderData: (previous) => previous,
    refetchInterval: (query) =>
      query.state.data?.jobs.some((j) => j.status === "queued" || j.status === "running" || j.stopping) ? 1500 : 15_000,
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

/** Upload an image to send with a message (raw body; the server checks its bytes). */
export function useAttach() {
  return useMutation({
    mutationFn: (file: File) => upload<StoredFile>(`/uploads/attachments?${new URLSearchParams({ name: file.name })}`, file),
  });
}

/** pui AiChat's `onAttach`: each file stored as an attachment, back as the chip it shows (its
 *  id is what a request sends). */
export function useChatAttach() {
  const { mutateAsync } = useAttach();
  return useCallback(
    (files: File[]) =>
      Promise.all(
        files.map((file) =>
          mutateAsync(file).then((stored) => ({ id: stored.id, name: stored.filename, url: stored.url, type: stored.content_type })),
        ),
      ),
    [mutateAsync],
  );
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
      void queryClient.invalidateQueries(); // the run it carries on has pages of its own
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

/** Delete these prompts and all their versions. The list reloads either way, so one that
 *  failed part-way (something still runs on it: 409) shows what is left. */
export function useDeletePrompts() {
  return useMutation({
    mutationFn: (promptKeys: readonly string[]) => Promise.all(promptKeys.map((key) => del(`/prompts/${encodeURIComponent(key)}`))),
    onSuccess: (_, promptKeys) => {
      for (const key of promptKeys) queryClient.removeQueries({ queryKey: keys.prompt(key) });
      notify.success(promptKeys.length === 1 ? `Deleted ${promptKeys[0]}` : `Deleted ${promptKeys.length} prompts`);
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: keys.prompts, exact: true }),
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

/** Delete catalog models (no call is billed at them, and a sync keeps them deleted), or
 *  restore deleted ones. A provider's model facts follow its prices, so those reload too. */
export function useDeletePrices(restore = false) {
  return useMutation({
    mutationFn: (models: PriceKey[]) =>
      post<{ deleted?: number; restored?: number }>(restore ? "/models/restore" : "/models/delete", { models }),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["models"] });
      void queryClient.invalidateQueries({ queryKey: keys.providers });
      const n = (restore ? result.restored : result.deleted) ?? 0;
      notify.success(`${n.toLocaleString()} ${n === 1 ? "model" : "models"} ${restore ? "restored" : "deleted"}`);
    },
  });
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
