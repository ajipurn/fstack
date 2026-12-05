/** Query/mutation hooks. One place for keys, endpoints and cache updates. */
import { useMutation, useQuery } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { useNavigate } from "react-router";
import { del, get, post, put } from "./api";
import { notify } from "./notify";
import { keys, queryClient } from "./query";
import { withTransition } from "./theme";
import type {
  Agent,
  Call,
  CatalogModel,
  Decision,
  Health,
  ModelsResponse,
  ProbeResult,
  PromptDetail,
  PromptSummary,
  PromptVersion,
  Provider,
  Run,
  RunStatus,
  RunSummary,
  SyncResult,
  UsageSummary,
  WorkspaceSettings,
} from "./types";

/** A run still moving: the workers pick it up, work on it, or wait for a person. */
export const active = (status: RunStatus) => status === "queued" || status === "running" || status === "waiting";

// ── reads ───────────────────────────────────────────────────────────────────

/** Polled: the header shows whether the agent workers are up. */
export const useHealth = () =>
  useQuery({ queryKey: keys.health, queryFn: () => get<Health>("/health"), refetchInterval: 15_000 });
export const useAgent = () => useQuery({ queryKey: keys.agent, queryFn: () => get<Agent>("/agent"), staleTime: 15_000 });
export const useProviders = () => useQuery({ queryKey: keys.providers, queryFn: () => get<Provider[]>("/providers") });
export const usePrompts = () => useQuery({ queryKey: keys.prompts, queryFn: () => get<PromptSummary[]>("/prompts") });
export const usePrompt = (key: string) =>
  useQuery({
    queryKey: keys.prompt(key),
    queryFn: () => get<PromptDetail>(`/prompts/${encodeURIComponent(key)}`),
    enabled: !!key,
  });
export const useModels = (catalog: string, q: string) =>
  useQuery({
    queryKey: keys.models(catalog, q),
    queryFn: () => get<ModelsResponse>(`/models?${new URLSearchParams({ catalog, q, limit: "200" })}`),
    placeholderData: (previous) => previous,
  });

/** The latest runs; polled quickly while one of them is still moving. */
export const useRuns = () =>
  useQuery({
    queryKey: keys.runs,
    queryFn: () => get<RunSummary[]>("/agent/runs"),
    refetchInterval: (query) => (query.state.data?.some((run) => active(run.status)) ? 1500 : 15_000),
  });

/**
 * One run with its steps, polled while a worker has it. A waiting or finished run only
 * changes when someone acts (useDecide refreshes it).
 */
export const useRun = (id: string) =>
  useQuery({
    queryKey: keys.run(id),
    queryFn: () => get<Run>(`/agent/runs/${encodeURIComponent(id)}`),
    enabled: !!id,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === "queued" || status === "running" ? 1000 : false;
    },
  });

export const useUsage = (days: number) =>
  useQuery({
    queryKey: keys.usage(days),
    queryFn: () => get<UsageSummary>(`/usage/summary?days=${days}`),
    placeholderData: (previous) => previous,
  });
export const useCalls = (filters: { status?: string; limit?: number }) => {
  const params = new URLSearchParams(
    Object.entries({ limit: "50", ...filters })
      .filter(([, v]) => v !== undefined && v !== "")
      .map(([k, v]) => [k, String(v)]),
  );
  return useQuery({
    queryKey: keys.calls(Object.fromEntries(params)),
    queryFn: () => get<Call[]>(`/usage/calls?${params}`),
    placeholderData: (previous) => previous,
  });
};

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

/** Ask the agent: queues a run, then opens it. */
export function useAsk() {
  const navigate = useNavigate();
  return useMutation({
    mutationFn: (question: string) => post<{ id: string }>("/agent/runs", { question }),
    onSuccess: ({ id }) => {
      void queryClient.invalidateQueries({ queryKey: keys.runs });
      void queryClient.invalidateQueries({ queryKey: keys.health });
      navigate(`/agent/runs/${id}`);
    },
  });
}

/** Approve or reject the tool call a waiting run asks about; the run then carries on. */
export function useDecide(id: string) {
  return useMutation({
    mutationFn: (decision: Decision) => post<{ status: RunStatus }>(`/agent/runs/${encodeURIComponent(id)}/approval`, { decision }),
    onSuccess: (_result, decision) => {
      void queryClient.invalidateQueries({ queryKey: keys.runs });
      notify.success(decision === "approved" ? "Approved: the agent carries on" : "Rejected: the agent carries on without it");
    },
  });
}

/** The workspace's provider and model for new runs. */
export function useChooseAgentModel() {
  return useMutation({
    mutationFn: (body: { provider_id: string; model: string }) => put<Agent>("/agent", body),
    onSuccess: (agent) => {
      queryClient.setQueryData(keys.agent, agent);
      if (agent.model) notify.success(`New runs use ${agent.model}`);
    },
  });
}

// ── Configure ───────────────────────────────────────────────────────────────

/** What POST/PUT /providers take: the provider's fields, and a key only when one is typed. */
export type ProviderInput = Pick<Provider, "name" | "kind" | "protocol" | "base_url" | "region" | "catalog_id" | "models" | "enabled"> & {
  api_key?: string;
};

/** The agent's info names providers and models: refresh it with them. */
const refreshProviders = () => {
  void queryClient.invalidateQueries({ queryKey: keys.providers });
  void queryClient.invalidateQueries({ queryKey: keys.agent });
};

export function useSaveProvider() {
  return useMutation({
    mutationFn: ({ id, revision, ...body }: ProviderInput & { id?: string; revision?: number }) =>
      id ? put<Provider>(`/providers/${id}`, { ...body, revision }) : post<Provider>("/providers", body),
    onSuccess: (provider, vars) => {
      refreshProviders();
      void queryClient.invalidateQueries({ queryKey: ["models"] }); // its catalog's prices load on save
      notify.success(vars.id ? `Saved ${provider.name}` : `Added ${provider.name}`);
    },
  });
}

export function useDeleteProvider() {
  return useMutation({
    mutationFn: (id: string) => del(`/providers/${id}`),
    onSuccess: () => {
      refreshProviders();
      notify.success("Provider removed");
    },
  });
}

export function useProbe() {
  return useMutation({
    meta: { silent: true },
    mutationFn: (body: ProviderInput & { provider_id?: string }) => post<ProbeResult>("/providers/probe", body),
    onSuccess: (result, vars) => {
      if (vars.provider_id) refreshProviders();
      if (result.ok) notify.success(result.message);
      else notify.error(result.message);
    },
  });
}

export function useSyncPrices() {
  return useMutation({
    mutationFn: () => post<SyncResult>("/models/sync"),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["models"] });
      notify.success(`${result.models.toLocaleString()} models synced`);
    },
  });
}

export type ManualPrice = {
  catalog_id: string;
  model_id: string;
  name?: string;
  input: number;
  output: number;
  cache_read?: number | null;
};

export function useSetPrice() {
  return useMutation({
    mutationFn: (body: ManualPrice) => put<CatalogModel>("/models/manual", body),
    onSuccess: (price) => {
      void queryClient.invalidateQueries({ queryKey: ["models"] });
      notify.success(`Price set for ${price.model_id}`);
    },
  });
}

const setPrompt = (prompt: PromptDetail) => {
  queryClient.setQueryData(keys.prompt(prompt.key), prompt);
  void queryClient.invalidateQueries({ queryKey: keys.prompts, exact: true });
  void queryClient.invalidateQueries({ queryKey: keys.agent });
};

export function useCreatePrompt() {
  return useMutation({
    mutationFn: (body: { key: string; name: string; description: string; system: string; user_template: string }) =>
      post<PromptDetail>("/prompts", body),
    onSuccess: setPrompt,
  });
}

export function useDeletePrompt(key: string) {
  return useMutation({
    mutationFn: () => del(`/prompts/${encodeURIComponent(key)}`),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: keys.prompt(key) });
      void queryClient.invalidateQueries({ queryKey: keys.prompts, exact: true });
      void queryClient.invalidateQueries({ queryKey: keys.agent });
      notify.success(`Deleted ${key}`);
    },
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
