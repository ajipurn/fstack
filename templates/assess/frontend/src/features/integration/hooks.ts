/** The integration module's server state: its query keys, endpoints and cache updates. */
import { useMutation, useQuery } from "@tanstack/react-query";
import { ApiError, get, post, put } from "../../lib/api";
import { notify } from "../../lib/notify";
import { queryClient } from "../../lib/query";
import { postFile, query, send, uploadWorkbook } from "../narratives/hooks";
import type {
  Breakdown,
  Instrument,
  InstrumentInput,
  IntegrationExport,
  IntegrationParticipant,
  LevelWeights,
  LevelWrite,
  Lookup,
  LookupRow,
  RatingSource,
  ResultsImport,
  ResultsReport,
  Source,
} from "./types";

const BASE = "/integration";

/**
 * Under the narratives' keys: integration builds on them (its results become their ratings
 * and marks), so whatever refreshes the narratives (a library or roster import) refreshes it too.
 */
export const keys = {
  all: ["narratives", "integration"] as const,
  source: ["narratives", "integration", "source"] as const,
  instruments: ["narratives", "integration", "instruments"] as const,
  level: (level: string) => ["narratives", "integration", "level", level] as const,
  lookup: ["narratives", "integration", "lookup"] as const,
  imports: ["narratives", "integration", "imports"] as const,
  participants: (level: string) => ["narratives", "integration", "participants", level] as const,
  participant: (id: string) => ["narratives", "integration", "participant", id] as const,
};

/** A change here can change any participant's ratings, marks and narratives: refresh them all. */
const refresh = () => void queryClient.invalidateQueries({ queryKey: ["narratives"] });

// ── reads ───────────────────────────────────────────────────────────────────

export const useSource = () => useQuery({ queryKey: keys.source, queryFn: () => get<Source>(`${BASE}/source`) });
export const useInstruments = () => useQuery({ queryKey: keys.instruments, queryFn: () => get<Instrument[]>(`${BASE}/instruments`) });
export const useLevelWeights = (level: string) =>
  useQuery({
    queryKey: keys.level(level),
    queryFn: () => get<LevelWeights>(`${BASE}/levels/${encodeURIComponent(level)}`),
    enabled: !!level,
  });
export const useLookup = () => useQuery({ queryKey: keys.lookup, queryFn: () => get<Lookup>(`${BASE}/lookup`) });
export const useResultImports = () =>
  useQuery({ queryKey: keys.imports, queryFn: () => get<ResultsImport[]>(`${BASE}/results/imports`) });

/** Every participant of `level` with their integration status (null without results). */
export const useIntegrationParticipants = (level: string, enabled = true) =>
  useQuery({
    queryKey: keys.participants(level),
    queryFn: () => get<IntegrationParticipant[]>(`${BASE}/participants${query({ level })}`),
    enabled: enabled && !!level,
    placeholderData: (previous) => previous,
  });

/** One participant's breakdown: per competency, its key actions with each instrument's part. */
export const useBreakdown = (id: string, enabled = true) =>
  useQuery({
    queryKey: keys.participant(id),
    queryFn: () => get<Breakdown>(`${BASE}/participants/${encodeURIComponent(id)}`),
    enabled: enabled && !!id,
  });

// ── writes ──────────────────────────────────────────────────────────────────

export function useSaveSource() {
  return useMutation({
    mutationFn: (body: { rating_source: RatingSource; reviewer: string }) => put<Source>(`${BASE}/source`, body),
    onSuccess: (source) => {
      queryClient.setQueryData(keys.source, source);
      refresh();
      notify.success(source.rating_source === "integration" ? "Ratings now come from integration" : "Ratings now come from imported workbooks");
    },
  });
}

export function useSaveInstruments() {
  return useMutation({
    meta: { silent: true }, // the save bar says why
    mutationFn: (body: { instruments: InstrumentInput[]; reviewer: string }) => put<Instrument[]>(`${BASE}/instruments`, body),
    onSuccess: (instruments) => {
      queryClient.setQueryData(keys.instruments, instruments);
      refresh();
      notify.success("Instruments saved");
    },
  });
}

export function useSaveLevel(level: string) {
  return useMutation({
    meta: { silent: true }, // the page says why, and offers a reload on a 409
    mutationFn: (body: LevelWrite) => put<LevelWeights>(`${BASE}/levels/${encodeURIComponent(level)}`, body),
    onSuccess: (saved) => {
      queryClient.setQueryData(keys.level(saved.level), saved);
      refresh();
      notify.success(`Saved the weights of ${saved.level}`);
    },
  });
}

/** Someone saved first: the API answers 409 with who. */
export const isConflict = (error: unknown) => error instanceof ApiError && error.status === 409;

export function useSaveLookup() {
  return useMutation({
    meta: { silent: true },
    mutationFn: (body: { rows: Omit<LookupRow, "updated_by" | "updated_at">[]; reviewer: string }) => put<Lookup>(`${BASE}/lookup`, body),
    onSuccess: (lookup) => {
      queryClient.setQueryData(keys.lookup, lookup);
      refresh();
      notify.success("Rating lookup saved");
    },
  });
}

export function useFillLookup() {
  return useMutation({
    mutationFn: (body: { counts?: number[]; overwrite: boolean; reviewer: string }) => post<Lookup>(`${BASE}/lookup/fill`, body),
    onSuccess: (lookup, { overwrite }) => {
      queryClient.setQueryData(keys.lookup, lookup);
      refresh();
      notify.success(overwrite ? "Set every combination from the rule" : "Filled the empty combinations from the rule");
    },
  });
}

export function useImportResults() {
  return useMutation({
    meta: { silent: true }, // the dialog shows the 422 that names the rows
    mutationFn: ({ file, reviewer }: { file: File; reviewer: string }) => uploadWorkbook<ResultsReport>(`${BASE}/results`, file, reviewer),
    onSuccess: (report) => {
      if (report.import) refresh();
    },
  });
}

export function useDeleteResultImport() {
  return useMutation({
    mutationFn: async ({ id, reviewer }: { id: string; reviewer: string }) => {
      const response = await send(`${BASE}/results/imports/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { "X-Reviewer": encodeURIComponent(reviewer) },
      });
      return (await response.json()) as { id: string; participants: number };
    },
    onSuccess: (result) => {
      refresh();
      notify.success(`Deleted the import and the results of ${result.participants} ${result.participants === 1 ? "participant" : "participants"}`);
    },
  });
}

/** Every participant's computed results (of a level, or some of them) as a workbook. */
export function useExportIntegration() {
  return useMutation({
    mutationFn: (body: IntegrationExport) => postFile(`${BASE}/export`, body, "integration.xlsx"),
    onSuccess: (filename) => notify.success(`Saved ${filename}`),
  });
}

/** The results workbook to fill in: a sheet per instrument, a row per participant. */
export const TEMPLATE_URL = `${BASE}/results/template`;
