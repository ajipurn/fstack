/** The narratives module's server state: its query keys, endpoints and cache updates. */
import { useMutation, useQuery } from "@tanstack/react-query";
import { ApiError, del, get, post, put, upload } from "../../lib/api";
import { saveBlob, filenameFrom } from "../../lib/download";
import { notify } from "../../lib/notify";
import { keys as coreKeys, queryClient } from "../../lib/query";
import type { Session } from "../../lib/types";
import type {
  ExportRequest,
  Library,
  LibraryReport,
  NarrativeSettings,
  NarrativeView,
  Participant,
  Payloads,
  RatingImport,
  RatingLevel,
  RatingLevelsResult,
  RatingsReport,
  RosterReport,
  Run,
  RunDetail,
  SectionKey,
  Summaries,
} from "./types";

const BASE = "/narratives";

export const keys = {
  all: ["narratives"] as const,
  library: ["narratives", "library"] as const,
  ratingLevels: ["narratives", "rating-levels"] as const,
  settings: ["narratives", "settings"] as const,
  participants: (level: string) => ["narratives", "participants", level] as const,
  imports: ["narratives", "imports"] as const,
  summaries: (level: string) => ["narratives", "summaries", level] as const,
  narrative: (id: string) => ["narratives", "narrative", id] as const,
  payloads: (id: string) => ["narratives", "payloads", id] as const,
  runs: (level: string) => ["narratives", "runs", level] as const,
  run: (id: string) => ["narratives", "run", id] as const,
};

/** `?a=1&b=2` from the values that are set; "" when none is. */
export function query(values: Record<string, string | boolean | undefined | null>): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined || value === null || value === "" || value === false) continue;
    params.set(name, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

/** A job that is still to finish: worth polling. */
export const active = (status: string | undefined) => status === "queued" || status === "running";

/** Everything the module shows can change after an import, a run or a review. */
const refresh = () => void queryClient.invalidateQueries({ queryKey: keys.all });

// ── reads ───────────────────────────────────────────────────────────────────

export const useLibrary = () => useQuery({ queryKey: keys.library, queryFn: () => get<Library>(`${BASE}/library`) });
export const useRatingLevels = () =>
  useQuery({ queryKey: keys.ratingLevels, queryFn: () => get<RatingLevel[]>(`${BASE}/rating-levels`) });
export const useNarrativeSettings = () =>
  useQuery({ queryKey: keys.settings, queryFn: () => get<NarrativeSettings>(`${BASE}/settings`) });

/** The participants of `level` with their coverage. */
export const useParticipants = (level: string) =>
  useQuery({
    queryKey: keys.participants(level),
    queryFn: () => get<Participant[]>(`${BASE}/participants${query({ level })}`),
    enabled: !!level,
    placeholderData: (previous) => previous,
  });
export const useRatingImports = () =>
  useQuery({ queryKey: keys.imports, queryFn: () => get<RatingImport[]>(`${BASE}/ratings/imports`) });

/** Per participant: skip reason, latest and approved narratives (stale or not), the run to
 *  write them. Polled while a run is still to write someone. */
export const useSummaries = (level: string) =>
  useQuery({
    queryKey: keys.summaries(level),
    queryFn: () => get<Summaries>(`${BASE}/summaries${query({ level })}`),
    enabled: !!level,
    placeholderData: (previous) => previous,
    refetchInterval: (q) => (Object.values(q.state.data ?? {}).some((summary) => summary.active_run) ? 3000 : false),
  });

/** The participant's plan and narratives, polled while a run is still to write them. */
export const useNarrative = (id: string) =>
  useQuery({
    queryKey: keys.narrative(id),
    queryFn: () => get<NarrativeView>(`${BASE}/participants/${encodeURIComponent(id)}/narrative`),
    enabled: !!id,
    refetchInterval: (q) => (q.state.data?.active_runs.length ? 2500 : false),
  });
export const usePayloads = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: keys.payloads(id),
    queryFn: () => get<Payloads>(`${BASE}/participants/${encodeURIComponent(id)}/preview`),
    enabled: enabled && !!id,
    staleTime: 0,
  });

/** The level's latest runs, polled while one is queued or running. */
export const useRuns = (level: string) =>
  useQuery({
    queryKey: keys.runs(level),
    queryFn: () => get<Run[]>(`${BASE}/runs${query({ level })}`),
    enabled: !!level,
    refetchInterval: (q) => (q.state.data?.some((run) => active(run.status) || run.stopping) ? 2000 : false),
  });
export const useRun = (id: string | null) =>
  useQuery({
    queryKey: keys.run(id ?? ""),
    queryFn: () => get<RunDetail>(`${BASE}/runs/${encodeURIComponent(id ?? "")}`),
    enabled: !!id,
    refetchInterval: (q) => (active(q.state.data?.status) || q.state.data?.stopping ? 2000 : false),
  });

// ── imports ─────────────────────────────────────────────────────────────────

type Upload = { file: File; reviewer: string };

export function useImportLibrary() {
  return useMutation({
    meta: { silent: true }, // the dialog shows the 422 that names the rows
    mutationFn: ({ file, reviewer, dryRun }: Upload & { dryRun: boolean }) =>
      upload<LibraryReport>(`${BASE}/library${query({ filename: file.name, reviewer, dry_run: dryRun })}`, file),
    onSuccess: (report) => {
      if (!report.dry_run) refresh();
    },
  });
}

export function useImportRatingLevels() {
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ file, reviewer }: Upload) =>
      upload<RatingLevelsResult>(`${BASE}/rating-levels${query({ filename: file.name, reviewer })}`, file),
    onSuccess: refresh,
  });
}

export function useSaveRatingLevels() {
  return useMutation({
    mutationFn: (body: { levels: Omit<RatingLevel, "updated_by" | "updated_at">[]; reviewer: string }) =>
      put<RatingLevelsResult>(`${BASE}/rating-levels`, body),
    onSuccess: (result) => {
      queryClient.setQueryData(keys.ratingLevels, result.levels);
      refresh();
      notify.success(result.changed ? "Rating levels saved" : "Nothing changed");
    },
  });
}

export function useImportRoster() {
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ file, reviewer }: Upload) =>
      upload<RosterReport>(`${BASE}/participants/import${query({ filename: file.name, reviewer })}`, file),
    onSuccess: refresh,
  });
}

export function useAddParticipant() {
  return useMutation({
    meta: { silent: true },
    mutationFn: (body: { ref: string; email: string | null; name: string; level: string; reviewer: string }) =>
      post<Participant>(`${BASE}/participants`, body),
    onSuccess: (participant) => {
      refresh();
      notify.success(`Added ${participant.ref}`);
    },
  });
}

export function useImportRatings() {
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ file, reviewer }: Upload) =>
      upload<RatingsReport>(`${BASE}/ratings${query({ filename: file.name, reviewer })}`, file),
    onSuccess: (report) => {
      if (report.import) refresh();
    },
  });
}

export function useDeleteRatingImport() {
  return useMutation({
    mutationFn: (id: string) => del<{ id: string; participants: number }>(`${BASE}/ratings/imports/${encodeURIComponent(id)}`),
    onSuccess: (result) => {
      refresh();
      notify.success(`Deleted the import and the ratings of ${result.participants} ${result.participants === 1 ? "participant" : "participants"}`);
    },
  });
}

export function useSaveNarrativeSettings() {
  return useMutation({
    mutationFn: (body: { language: string; reviewer: string }) => put<NarrativeSettings>(`${BASE}/settings`, body),
    onSuccess: (settings) => {
      queryClient.setQueryData(keys.settings, settings);
      refresh();
      notify.success("Output language saved");
    },
  });
}

// ── runs ────────────────────────────────────────────────────────────────────

export type RunStart = {
  level: string;
  participant_ids: string[];
  provider_id: string;
  model: string;
  concurrency: number;
  reviewer: string;
};

export function useStartRun() {
  return useMutation({
    meta: { silent: true }, // the dialog says why (prompts not published, a run already going)
    mutationFn: (body: RunStart) => post<RunDetail>(`${BASE}/runs`, body),
    onSuccess: (run) => {
      queryClient.setQueryData(keys.run(run.id), run);
      refresh();
      notify.success(`Queued ${run.counts.queued} ${run.counts.queued === 1 ? "participant" : "participants"}`);
    },
  });
}

export function useRunAction() {
  return useMutation({
    mutationFn: ({ id, action, reviewer }: { id: string; action: "retry" | "cancel"; reviewer: string }) =>
      post<RunDetail>(`${BASE}/runs/${encodeURIComponent(id)}/${action}`, { reviewer }),
    onSuccess: (run, { action }) => {
      queryClient.setQueryData(keys.run(run.id), run);
      refresh();
      notify.success(action === "retry" ? "Queued again" : "Stopping the run");
    },
  });
}

// ── review ──────────────────────────────────────────────────────────────────

/** A 409 means someone changed the narrative first: reload it so the next try has its revision. */
const onConflict = (error: Error) => {
  if (error instanceof ApiError && error.status === 409) refresh();
};

export function useEditParagraph() {
  return useMutation({
    mutationFn: ({ id, section, slot, ...body }: { id: string; section: SectionKey; slot: number; text: string | null; revision: number; reviewer: string }) =>
      put<{ id: string; revision: number }>(`${BASE}/narratives/${encodeURIComponent(id)}/paragraphs/${section}/${slot}`, body),
    onSuccess: (_result, { text }) => {
      refresh();
      notify.success(text === null ? "Restored the generated text" : "Saved");
    },
    onError: onConflict,
  });
}

export function useApproval() {
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; approved: boolean; revision: number; acknowledge_stale: boolean; reviewer: string }) =>
      put<{ id: string; status: string; revision: number }>(`${BASE}/narratives/${encodeURIComponent(id)}/approval`, body),
    onSuccess: (_result, { approved }) => {
      refresh();
      notify.success(approved ? "In the report" : "Withdrawn from the report");
    },
    onError: onConflict,
  });
}

// ── files ───────────────────────────────────────────────────────────────────

/**
 * POST a JSON body and save the file the API answers with (`lib/download`'s `downloadFile` is
 * GET only, and `api()` reads JSON). The session's CSRF token comes from its query, as `api()`
 * has it. Errors reject as `ApiError`s.
 */
export async function postFile(path: string, body: unknown, fallback: string): Promise<string> {
  const csrf = queryClient.getQueryData<Session | null>(coreKeys.session)?.csrf_token ?? "";
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "Can’t reach the API. Is `uv run tasks.py api` running?");
  }
  if (!response.ok) {
    let detail = `Request failed (${response.status}).`;
    try {
      const payload = JSON.parse(await response.text()) as { detail?: unknown };
      if (typeof payload.detail === "string" && payload.detail.trim()) detail = payload.detail;
    } catch {
      // Not JSON: the status says enough.
    }
    throw new ApiError(response.status, detail);
  }
  const filename = filenameFrom(response.headers.get("Content-Disposition"), fallback);
  saveBlob(await response.blob(), filename);
  return filename;
}

/** The approved (or latest) narratives of a level's participants, as a file. */
export function useExport() {
  return useMutation({
    mutationFn: (body: ExportRequest) => postFile(`${BASE}/export`, body, `narratives.${body.format}`),
    onSuccess: (filename) => notify.success(`Saved ${filename}`),
  });
}

export const sampleUrl = (kind: "library" | "roster" | "ratings") => `${BASE}/samples/${kind}`;
