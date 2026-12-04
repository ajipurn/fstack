/** Query/mutation hooks. One place for keys, endpoints and cache updates. */
import { useMutation, useQuery } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { useNavigate } from "react-router";
import { get, post, put } from "./api";
import { notify } from "./notify";
import { keys, queryClient } from "./query";
import { withTransition } from "./theme";
import type { Agent, Call, Decision, Health, Run, RunStatus, RunSummary, UsageSummary, WorkspaceSettings } from "./types";

/** A run still moving: the workers pick it up, work on it, or wait for a person. */
export const active = (status: RunStatus) => status === "queued" || status === "running" || status === "waiting";

// ── reads ───────────────────────────────────────────────────────────────────

/** Polled: the header shows whether the agent workers are up. */
export const useHealth = () =>
  useQuery({ queryKey: keys.health, queryFn: () => get<Health>("/health"), refetchInterval: 15_000 });
export const useAgent = () => useQuery({ queryKey: keys.agent, queryFn: () => get<Agent>("/agent"), staleTime: 60_000 });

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
      navigate(`/runs/${id}`);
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
