/** What the narratives API (/api/narratives, backend/app/api/routes/narratives.py) answers. */

import type { JobProgress, JobUsage } from "../../lib/types";

/** A library list: what a paragraph's sentences come from. */
export type ListName = "strengths" | "development" | "advice";
/** A key action's mark: `+` above, `/` adequate, `-` below what the level expects. */
export type Mark = "+" | "/" | "-";
export type SectionKey = "strengths" | "development" | "advice" | "competency_summary" | "executive_summary";

// ── library and rating levels ───────────────────────────────────────────────

export type RatingLevel = {
  score: number;
  label: string;
  interpretation: string;
  band_start: number;
  band_end: number;
  updated_by?: string | null;
  updated_at?: string | null;
};

export type LibraryItem = { item_no: number; text: string };
export type LibraryKeyAction = { code: string; name: string; activity: string | null };

export type LibraryCompetency = {
  code: string;
  name: string;
  definition: string | null;
  digest: string;
  lists: Record<ListName, LibraryItem[]>;
  key_actions: LibraryKeyAction[];
};

export type LibraryLevel = {
  level: string;
  source_file: string;
  imported_by: string;
  imported_at: string;
  competencies: LibraryCompetency[];
  counts: { competencies: number; key_actions: number; items: number };
  /** Key actions without an activity phrase: paragraphs name them by their name. */
  without_activity: string[];
};

export type Library = { levels: LibraryLevel[]; rating_levels: RatingLevel[] };

export type LibraryReport = {
  dry_run: boolean;
  source_file: string;
  source_sha256: string;
  levels: {
    level: string;
    new: boolean;
    competencies: {
      code: string;
      name: string;
      status: "added" | "changed" | "unchanged";
      items_changed: boolean;
      items: Record<ListName, number>;
      digest: string;
    }[];
    key_actions: { count: number; added: string[]; changed: string[]; without_activity: string[] };
    removed: { competencies: string[]; key_actions: string[] };
  }[];
  rating_levels: { count: number; changed: boolean } | null;
};

export type RatingLevelsResult = { count: number; changed: boolean; levels: RatingLevel[] };

export type NarrativeSettings = { language: string; languages: { code: string; name: string }[] };

// ── participants and ratings ────────────────────────────────────────────────

export type Coverage = {
  competencies: { rated: number; total: number; missing: string[] };
  key_actions: { marked: number; total: number; missing: string[] };
};

export type ImportRef = { id: string; source_file: string; imported_by: string; imported_at: string };

export type Participant = {
  id: string;
  ref: string;
  email: string | null;
  name: string;
  level: string;
  input_digest: string | null;
  revision: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  coverage: Coverage;
  /** The ratings import their ratings and marks came from. */
  ratings_import: ImportRef | null;
};

export type RosterReport = { source_file: string; rows: number; added: string[]; updated: string[]; unchanged: number };

export type Unmatched = { row: number; email: string | null; ref: string | null };

export type RatingsSummary = {
  sheet: string;
  header_row: number;
  columns: { competencies: string[]; notes: string[]; key_actions: string[]; scores: string[] };
  rows: number;
  empty_rows: number;
  matched: number;
  /** The first 200; `unmatched_count` is the whole count. */
  unmatched: Unmatched[];
  unmatched_count: number;
  ratings: number;
  marks: number;
  notes: number;
};

export type RatingsReport = RatingsSummary & {
  /** null: no row matched a participant, and nothing was written. */
  import: ImportRef | null;
  participants: { row: number; participant_id: string; ref: string; matched_by: "email" | "ref"; ratings: number; marks: number }[];
};

export type RatingImport = ImportRef & {
  source_sha256: string;
  /** Participants whose ratings or marks still come from it. */
  participants: number;
  summary: Partial<RatingsSummary>;
};

// ── plan, narratives and runs ───────────────────────────────────────────────

export type DecidedBy = "rating" | "mean_score" | "plus" | "slash" | "minus" | "order";

export type RankRow = {
  code: string;
  name: string;
  sort_order: number;
  rating: number | null;
  rating_label: string;
  plus: number;
  slash: number;
  minus: number;
  unmarked: number;
  mean_score: number | null;
  role: "strength" | "development" | null;
  slot: number | null;
  strength_candidate: boolean;
  development_candidate: boolean;
  decided_by: DecidedBy | null;
};

export type Ranking = {
  rule: string;
  strengths: string[];
  developments: string[];
  order: RankRow[];
  issues: string[];
};

export type PlannedAction = {
  code: string;
  name: string;
  mark: Mark;
  score: number | null;
  activity: string;
  /** No activity phrase: the paragraph names it by its name. */
  activity_fallback: boolean;
};

export type PlannedUnit = {
  section: SectionKey;
  title: string;
  slot: number;
  competency_code: string | null;
  competency_name: string | null;
  key_actions: PlannedAction[];
  offered: Partial<Record<ListName, number>>;
  digest: string;
};

export type Point = {
  point_no: number;
  mark: Mark;
  list: ListName;
  item_no: number;
  text: string;
  key_actions: { code: string; activity: string }[];
};

export type Paragraph = {
  section: SectionKey;
  slot: number;
  title: string;
  competency_code: string | null;
  competency_name: string | null;
  /** What the report uses: the reviewer's text when edited, else the generated one. */
  text: string;
  paragraph: string;
  edited: string | null;
  edited_by: string | null;
  edited_at: string | null;
  prompt_key: string;
  prompt_version: number;
  prompt_digest: string;
  payload_digest: string;
  library_digest: string | null;
  calls: number;
  points: Point[];
  /** Its model input would differ now. */
  stale?: boolean;
};

export type Narrative = {
  id: string;
  run_id: string;
  participant_id: string;
  level: string;
  status: "draft" | "approved";
  source_digest: string;
  ranking_rule: string;
  selection_rule: string;
  language: string;
  revision: number;
  created_at: string;
  approved_at: string | null;
  approved_by: string | null;
  provider: string;
  model: string;
  created_by: string;
  paragraphs: Paragraph[];
  /** Ratings, marks, scores or the rules changed since it was generated. */
  inputs_changed?: boolean;
  /** Its inputs changed, or any paragraph's model input would differ now. */
  stale?: boolean;
};

/** A run still to write the participant; `participants`: how many it writes in all. */
export type RunRef = { id: string; level: string; model: string; created_at: string; job_id: string; status: string; participants: number };

export type LastProblem = {
  run_id: string;
  status: "failed" | "skipped";
  reason: string | null;
  finished_at: string | null;
  run_status: string;
};

export type Category = { score: number | null; label: string | null; interpretation: string | null; mean: number | null };

/** GET /participants/{id}/narrative: everything the participant's narrative page shows. */
export type NarrativeView = {
  participant: { id: string; ref: string; name: string; level: string; revision: number };
  level: string;
  language: string;
  rules: { ranking: string; selection: string };
  /** Why a run would skip them; null when they can be written. */
  skip: string | null;
  active_runs: RunRef[];
  last_problem: LastProblem | null;
  ranking: Ranking | null;
  category: Category | null;
  sections: PlannedUnit[];
  skipped: { section: SectionKey; reason: string }[];
  issues: string[];
  calls: number;
  source_digest: string | null;
  narratives: { latest: Narrative | null; approved: Narrative | null };
};

export type Payloads = {
  participant_id: string;
  level: string;
  language: string;
  skip: string | null;
  paragraphs: { section: SectionKey; title: string; slot: number; competency_code: string | null; payload: unknown; digest: string }[];
};

export type NarrativeBrief = Pick<Narrative, "id" | "participant_id" | "status" | "source_digest" | "revision" | "created_at" | "approved_at" | "approved_by" | "stale" | "inputs_changed">;

/** GET /summaries: per participant id. */
export type Summary = {
  skip: string | null;
  calls: number;
  latest: NarrativeBrief | null;
  approved: NarrativeBrief | null;
  /** The run still to write them. */
  active_run: string | null;
};
export type Summaries = Record<string, Summary>;

export type JobStatus = "queued" | "running" | "succeeded" | "failed" | "interrupted" | "cancelled";
export type RunParticipantStatus = "queued" | "succeeded" | "failed" | "skipped";

export type Run = {
  id: string;
  job_id: string;
  level: string;
  provider_id: string;
  provider: string;
  model: string;
  prompts: Record<string, { key: string; version_id: string; version: number; digest: string }>;
  ranking_rule: string;
  selection_rule: string;
  language: string;
  concurrency: number;
  created_by: string;
  created_at: string;
  status: JobStatus;
  error: string | null;
  progress: JobProgress | null;
  started_at: string | null;
  finished_at: string | null;
  /** Cancelled while it ran, and that run hasn't returned yet: it can't be retried now. */
  stopping: boolean;
  counts: Record<RunParticipantStatus, number>;
  usage: JobUsage | null;
};

export type RunDetail = Run & {
  participants: {
    participant_id: string;
    ref: string | null;
    name: string | null;
    status: RunParticipantStatus;
    reason: string | null;
    narrative_id: string | null;
    finished_at: string | null;
  }[];
};

export type ExportRequest = {
  level: string;
  participant_ids?: string[];
  version: "approved" | "latest";
  format: "xlsx" | "json";
};
