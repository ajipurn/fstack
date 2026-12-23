/** Evals' query/mutation hooks. One place for their keys, endpoints and cache updates. */
import { useMutation, useQuery } from "@tanstack/react-query";
import { ApiError, del, get, getPage, post, put, upload } from "../../lib/api";
import { notify } from "../../lib/notify";
import { keys, queryClient } from "../../lib/query";
import type {
  CaseDetail,
  CaseResult,
  CaseWrite,
  Eval,
  EvalCase,
  EvalRunDetail,
  EvalRunStatus,
  EvalRunSummary,
  EvalSummary,
  EvalWrite,
  RunCreate,
} from "./types";

const evalKeys = {
  evals: ["evals"] as const,
  one: (id: string) => ["eval", id] as const,
  cases: (id: string) => ["eval", id, "cases"] as const,
  case: (id: string, caseId: string) => ["eval", id, "cases", caseId] as const,
  runs: (id: string) => ["eval", id, "runs"] as const,
  run: (runId: string) => ["eval-run", runId] as const,
  runCase: (runId: string, caseId: string) => ["eval-run", runId, "case", caseId] as const,
};

const at = (id: string) => `/evals/${encodeURIComponent(id)}`;
const runAt = (id: string) => `/evals/runs/${encodeURIComponent(id)}`;

/** Deleted, maybe while its page was open. */
export const isGone = (error: Error | null) => error instanceof ApiError && error.status === 404;

/** Not found is an answer, not a hiccup: no second try. */
const retry = (failures: number, error: Error) => !isGone(error) && failures < 2;

/** The worker moves a queued or running run on; nothing else changes it. */
export const isMoving = (status: EvalRunStatus) => status === "queued" || status === "running";

// ── reads ───────────────────────────────────────────────────────────────────

export const useEvals = (enabled = true) => useQuery({ queryKey: evalKeys.evals, queryFn: () => get<EvalSummary[]>("/evals"), enabled });

export const useEval = (id: string) => useQuery({ queryKey: evalKeys.one(id), queryFn: () => get<Eval>(at(id)), enabled: !!id, retry });

/** Every case, each text cut short: one opened has them whole (`useEvalCase`). */
export const useEvalCases = (id: string) => useQuery({ queryKey: evalKeys.cases(id), queryFn: () => get<EvalCase[]>(`${at(id)}/cases`), enabled: !!id });

export const useEvalCase = (id: string, caseId: string | null) =>
  useQuery({
    queryKey: evalKeys.case(id, caseId ?? ""),
    queryFn: () => get<EvalCase>(`${at(id)}/cases/${encodeURIComponent(caseId ?? "")}`),
    enabled: !!caseId,
    // The form starts from it: never from what an earlier edit left in the cache.
    gcTime: 0,
  });

/** A page of the eval's runs, newest first, and how many there are. Polled while one moves. */
export const useEvalRuns = (id: string, page: { limit: number; offset: number }) =>
  useQuery({
    queryKey: [...evalKeys.runs(id), page],
    queryFn: () => getPage<EvalRunSummary>(`${at(id)}/runs?limit=${page.limit}&offset=${page.offset}`),
    placeholderData: (previous) => previous,
    refetchInterval: (query) => (query.state.data?.items.some((run) => isMoving(run.status)) ? 1500 : false),
  });

/** Polled while queued or running, and after a cancel until its last answers are in. */
export const useEvalRun = (runId: string) =>
  useQuery({
    queryKey: evalKeys.run(runId),
    queryFn: () => get<EvalRunDetail>(runAt(runId)),
    enabled: !!runId,
    retry,
    refetchInterval: ({ state: { data, error } }) => (data && !isGone(error) && (isMoving(data.status) || data.stopping) ? 1500 : false),
  });

/** One case of a run in full, read again whenever its `row` in the run changes. */
export const useRunCase = (runId: string, row: CaseResult) =>
  useQuery({
    queryKey: [...evalKeys.runCase(runId, row.id), row.answers],
    queryFn: () => get<CaseDetail>(`${runAt(runId)}/cases/${encodeURIComponent(row.id)}`),
    placeholderData: (previous) => previous,
  });

// ── writes ──────────────────────────────────────────────────────────────────

/** An eval came, changed or went. Prompts lists the evals on each prompt. */
const listed = () => {
  void queryClient.invalidateQueries({ queryKey: evalKeys.evals });
  void queryClient.invalidateQueries({ queryKey: keys.prompts });
};

/** Create (`id` undefined, on `prompt_key`) or edit an eval. Silent: the form shows what went wrong. */
export function useSaveEval() {
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ id, ...body }: EvalWrite & ({ id: string; revision: number } | { id?: undefined; prompt_key: string })) =>
      id ? put<Eval>(at(id), body) : post<Eval>("/evals", body),
    onSuccess: (item) => {
      queryClient.setQueryData(evalKeys.one(item.id), item);
      listed();
    },
  });
}

export function useDeleteEval(id: string) {
  return useMutation({
    mutationFn: () => del(at(id)),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: evalKeys.one(id) });
      listed();
      notify.success("Eval deleted");
    },
  });
}

const casesChanged = (id: string) => {
  void queryClient.invalidateQueries({ queryKey: evalKeys.cases(id) });
  void queryClient.invalidateQueries({ queryKey: evalKeys.evals });
};

/** Add a case, or save the one `caseId` names. */
export function useSaveCase(id: string) {
  return useMutation({
    mutationFn: ({ caseId, ...body }: CaseWrite & { caseId?: string }) =>
      caseId ? put<EvalCase>(`${at(id)}/cases/${encodeURIComponent(caseId)}`, body) : post<EvalCase>(`${at(id)}/cases`, body),
    onSuccess: () => casesChanged(id),
  });
}

export function useDeleteCases(id: string) {
  return useMutation({
    mutationFn: (ids: string[]) => post<void>(`${at(id)}/cases/delete`, { ids }),
    onSuccess: () => casesChanged(id),
  });
}

/** Add a CSV file's cases: all of them or none. Silent: the dialog shows what is off. */
export function useImportCases(id: string) {
  return useMutation({
    meta: { silent: true },
    mutationFn: (file: File) => upload<{ added: number }>(`/uploads/evals/${encodeURIComponent(id)}/cases`, file),
    onSuccess: ({ added }) => {
      casesChanged(id);
      notify.success(added === 1 ? "1 case added" : `${added} cases added`);
    },
  });
}

/** A run was queued, moved or went. */
const runsChanged = (evalId: string) => {
  void queryClient.invalidateQueries({ queryKey: evalKeys.runs(evalId) });
  void queryClient.invalidateQueries({ queryKey: evalKeys.evals });
  void queryClient.invalidateQueries({ queryKey: keys.jobs });
};

const setRun = (run: EvalRunDetail) => {
  queryClient.setQueryData(evalKeys.run(run.id), run);
  runsChanged(run.set_id);
};

/** Silent: the dialog shows why a run can't start (a case lacks a variable, no judge). */
export function useStartEvalRun(id: string) {
  return useMutation({
    meta: { silent: true },
    mutationFn: (body: RunCreate) => post<EvalRunDetail>(`${at(id)}/runs`, body),
    onSuccess: setRun,
  });
}

// Resume and cancel answer 409 when the run has moved on (another tab, the worker): the
// error says so, and the run reloads to show where it is.
const reloadRun = (runId: string) => void queryClient.invalidateQueries({ queryKey: evalKeys.run(runId) });

export function useResumeEvalRun(runId: string) {
  return useMutation({
    mutationFn: () => post<EvalRunDetail>(`${runAt(runId)}/resume`),
    onSuccess: (run) => {
      setRun(run);
      notify.info("Queued again");
    },
    onError: () => reloadRun(runId),
  });
}

export function useCancelEvalRun(runId: string) {
  return useMutation({
    mutationFn: () => post<EvalRunDetail>(`${runAt(runId)}/cancel`),
    onSuccess: (run) => {
      setRun(run);
      notify.info("Run cancelled");
    },
    onError: () => reloadRun(runId),
  });
}

/** Delete a run with its answers (one still going is cancelled first); its calls stay in Usage. */
export function useDeleteEvalRun(evalId: string, runId: string) {
  return useMutation({
    mutationFn: () => del(runAt(runId)),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: evalKeys.run(runId) });
      notify.success("Run deleted");
    },
    onSettled: () => runsChanged(evalId),
  });
}
