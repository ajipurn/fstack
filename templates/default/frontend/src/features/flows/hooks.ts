/** Flows' query/mutation hooks. One place for their keys, endpoints and cache updates. */
import { useMutation, useQuery } from "@tanstack/react-query";
import { ApiError, del, get, getPage, post } from "../../lib/api";
import { notify } from "../../lib/notify";
import { keys, queryClient } from "../../lib/query";
import type { FlowGraph, FlowRunCreate, FlowRunDetail, FlowRunStatus, FlowRunSummary, FlowSummary } from "./types";

const flowKeys = {
  flows: ["flows"] as const,
  graph: (flow: string) => ["flow-graph", flow] as const,
  /** Every list of runs: one flow's, or ("") every flow's. */
  runs: ["flow-runs"] as const,
  flowRuns: (flow: string) => ["flow-runs", flow] as const,
  run: (id: string) => ["flow-run", id] as const,
};

// ── reads ───────────────────────────────────────────────────────────────────

/** The worker moves a queued or running run on; nothing else changes it. */
export const isMoving = (status: FlowRunStatus) => status === "queued" || status === "running";

/** The catalog: flows are code, so it changes only with their run counts. */
export const useFlows = (enabled = true) => useQuery({ queryKey: flowKeys.flows, queryFn: () => get<FlowSummary[]>("/flows"), enabled });

/** What the flow's page draws; null when the API can't read it from the code. */
export const useFlowGraph = (flow: string) =>
  useQuery({ queryKey: flowKeys.graph(flow), queryFn: () => get<FlowGraph | null>(`/flows/${encodeURIComponent(flow)}/graph`) });

/** A page of runs, newest first, of one flow or (`flow` "") of every flow, and how many there
 *  are. Polled while one of them moves. */
export const useFlowRuns = (flow: string, page: { limit: number; offset: number }) =>
  useQuery({
    queryKey: [...flowKeys.flowRuns(flow), page],
    queryFn: () => {
      const query = new URLSearchParams({ ...(flow ? { flow } : {}), limit: String(page.limit), offset: String(page.offset) });
      return getPage<FlowRunSummary>(`/flows/runs?${query}`);
    },
    placeholderData: (previous) => previous,
    refetchInterval: (query) => (query.state.data?.items.some((run) => isMoving(run.status)) ? 1500 : false),
  });

/** Deleted, maybe while its page was open. */
export const isGone = (error: Error | null) => error instanceof ApiError && error.status === 404;

/** Polled while queued or running. */
export const useFlowRun = (runId: string) =>
  useQuery({
    queryKey: flowKeys.run(runId),
    queryFn: () => get<FlowRunDetail>(`/flows/runs/${encodeURIComponent(runId)}`),
    enabled: !!runId,
    retry: (failures, error) => !isGone(error) && failures < 2,
    refetchInterval: ({ state: { data, error } }) => (data && !isGone(error) && isMoving(data.status) ? 1500 : false),
  });

// ── writes ──────────────────────────────────────────────────────────────────

/** A run was queued, moved or went: the run lists, the catalog's counts and the jobs reload. */
const changed = () => {
  void queryClient.invalidateQueries({ queryKey: flowKeys.runs });
  void queryClient.invalidateQueries({ queryKey: flowKeys.flows, exact: true });
  void queryClient.invalidateQueries({ queryKey: keys.jobs });
};

const setRun = (run: FlowRunDetail) => {
  queryClient.setQueryData(flowKeys.run(run.id), run);
  changed();
};

/** Queue a run of `name`. Silent: the form shows what went wrong (the input that doesn't fit,
 *  a disabled provider). */
export function useStartFlowRun(name: string) {
  return useMutation({
    meta: { silent: true },
    mutationFn: (body: FlowRunCreate) => post<FlowRunDetail>(`/flows/${encodeURIComponent(name)}/runs`, body),
    onSuccess: setRun,
  });
}

// Resume and cancel answer 409 when the run has moved on (another tab, the worker): the
// error says so, and the run reloads to show where it is.
const reloadRun = (runId: string) => void queryClient.invalidateQueries({ queryKey: flowKeys.run(runId) });

export function useResumeFlowRun(runId: string) {
  return useMutation({
    mutationFn: () => post<FlowRunDetail>(`/flows/runs/${encodeURIComponent(runId)}/resume`),
    onSuccess: (run) => {
      setRun(run);
      notify.info("Queued again");
    },
    onError: () => reloadRun(runId),
  });
}

export function useCancelFlowRun(runId: string) {
  return useMutation({
    mutationFn: () => post<FlowRunDetail>(`/flows/runs/${encodeURIComponent(runId)}/cancel`),
    onSuccess: (run) => {
      setRun(run);
      notify.info("Run cancelled");
    },
    onError: () => reloadRun(runId),
  });
}

/** Delete a run with its checkpoints (one still going is cancelled first); its calls stay in Usage. */
export function useDeleteFlowRun(runId: string) {
  return useMutation({
    mutationFn: () => del(`/flows/runs/${encodeURIComponent(runId)}`),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: flowKeys.run(runId) });
      notify.success("Run deleted");
    },
    onSettled: changed,
  });
}
