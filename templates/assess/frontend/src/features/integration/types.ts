/** What the integration API (/api/integration, backend/app/api/routes/integration.py) answers. */

import type { ImportRef } from "../narratives/types";

/** An instrument assesses each key action, or each competency (one result for all its key actions). */
export type Scope = "key_action" | "competency";
/** A colour (green, yellow, red), a level on a range with colour bands, or a score from −1 to 1. */
export type Kind = "colour" | "level" | "score";
export type Colour = "red" | "yellow" | "green";
/** A key action's or participant's integration: final, provisional (an optional instrument left out) or pending. */
export type Status = "final" | "provisional" | "pending";
export type RatingSource = "import" | "integration";

// ── instruments ─────────────────────────────────────────────────────────────

/** What PUT /instruments takes for each instrument, in order. */
export type InstrumentInput = {
  code: string;
  name: string;
  description: string;
  scope: Scope;
  kind: Kind;
  required: boolean;
  /** A level instrument's range and the levels where its colours change (≤ red_to red, ≥ green_from green). */
  level_min: number | null;
  level_max: number | null;
  red_to: number | null;
  green_from: number | null;
};

export type Instrument = InstrumentInput & {
  sort_order: number;
  updated_by: string | null;
  updated_at: string | null;
  /** Participants and results it holds: while it has any, it stays, with its scope and kind. */
  participants: number;
  results: number;
};

/** An instrument as the weights and the breakdown list it. */
export type InstrumentBrief = Pick<Instrument, "code" | "name" | "scope" | "kind" | "required">;

// ── the rating source ───────────────────────────────────────────────────────

export type Source = {
  rating_source: RatingSource;
  sources: RatingSource[];
  /** Participants holding ratings or marks from ratings workbooks. */
  imported_participants: number;
  /** Participants holding ratings or marks integration published. */
  published_participants: number;
  /** Participants with instrument results, by their integration status. */
  computed: Partial<Record<Status, number>>;
};

// ── weights ─────────────────────────────────────────────────────────────────

/** Instrument code → weight per mille (1000 = 100.0%); a set sums to 1000. */
export type WeightSet = Record<string, number>;

export type FrameworkCompetency = { code: string; name: string; key_actions: { code: string; name: string }[] };

/** GET /levels/{level}: the level's colour value, neutral band and weight sets, with its framework. */
export type LevelWeights = {
  level: string;
  rule: string;
  colour_value: number;
  neutral_band: number;
  /** A save names it: a newer one on the server is a 409. */
  revision: number;
  updated_by: string | null;
  updated_at: string | null;
  instruments: InstrumentBrief[];
  /** null until the level has one: its key actions without a set of their own are pending. */
  default: WeightSet | null;
  competencies: Record<string, WeightSet>;
  key_actions: Record<string, WeightSet>;
  framework: FrameworkCompetency[];
};

export type LevelWrite = {
  revision: number;
  colour_value: number;
  neutral_band: number;
  default: WeightSet | null;
  competencies: Record<string, WeightSet>;
  key_actions: Record<string, WeightSet>;
  reviewer: string;
};

// ── the rating lookup ───────────────────────────────────────────────────────

export type LookupRow = {
  key_action_count: number;
  red: number;
  yellow: number;
  green: number;
  /** A rating level's score. */
  rating: number;
  updated_by?: string | null;
  updated_at?: string | null;
};

export type Lookup = {
  rows: LookupRow[];
  /** How many key actions the library's competencies have. */
  counts: number[];
  /** The rating levels' scores. */
  scores: number[];
};

// ── results ─────────────────────────────────────────────────────────────────

export type SheetReport = {
  sheet: string;
  instrument: string;
  header_row: number;
  /** The key action (or competency) codes it has a column for. */
  columns: string[];
  notes: string[];
  rows: number;
  empty_rows: number;
  matched: number;
  /** Cells with a value, and cells with a reason instead (not rated, not assessed, flagged). */
  results: number;
  reasons: number;
};

export type UnmatchedResult = { sheet: string; row: number; email: string | null; ref: string | null };

export type ResultsSummary = {
  sheets: SheetReport[];
  matched: number;
  /** The first 200; `unmatched_count` is the whole count. */
  unmatched: UnmatchedResult[];
  unmatched_count: number;
};

export type ResultsReport = ResultsSummary & {
  /** null: no row matched a participant, and nothing was written. */
  import: ImportRef | null;
  participants: { participant_id: string; ref: string; matched_by: "email" | "ref"; instruments: string[]; status: Status | null }[];
  /** The matched participants by their integration status now. */
  status: Partial<Record<Status, number>>;
};

export type ResultsImport = ImportRef & {
  source_sha256: string;
  /** Participants, and results, that still come from it. */
  participants: number;
  results: number;
  summary: Partial<ResultsSummary>;
};

// ── what was computed ───────────────────────────────────────────────────────

/** GET /participants: one participant's integration status (null without results). */
export type IntegrationParticipant = {
  participant_id: string;
  ref: string;
  name: string;
  level: string;
  status: Status | null;
  /** Why it is pending, for people. */
  reasons: string[];
  computed_at: string | null;
  /** Their key actions by status. */
  key_actions: Partial<Record<Status, number>>;
  /** The instruments they have results of. */
  instruments: string[];
};

/** Why an instrument has no value: no row at all, or the reason its cell gave. */
export type ResultReason = "missing" | "not_rated" | "not_assessed" | "flagged";

/** One instrument's part in a key action's score. */
export type Contribution = {
  instrument: string;
  kind: Kind;
  required: boolean;
  /** Per mille, as the effective set gives it. */
  weight: number;
  value: number | null;
  /** The result's colour, or a level's. */
  colour: Colour | null;
  points: number | null;
  /** Its share of the score, 0–1; null when left out or waiting. */
  used: number | null;
  reason: ResultReason | null;
  note: string | null;
};

export type KeyActionBreakdown = {
  code: string;
  name: string;
  status: Status | null;
  score: number | null;
  colour: Colour | null;
  /** Which set its weights came from. */
  weights_from: "default" | "competency" | "key_action" | null;
  contributions: Contribution[];
  /** Required instruments without a value. */
  waiting: string[];
  /** Optional instruments without a value: their weight went to the others. */
  left_out: string[];
  /** What keeps it pending besides a result. */
  problem: string | null;
};

export type CompetencyBreakdown = {
  code: string;
  name: string;
  /** no_lookup: the rating lookup has no rating for its colours. */
  status: Status | "no_lookup" | null;
  red: number;
  yellow: number;
  green: number;
  rating: number | null;
  rating_label: string | null;
  reason: string | null;
  key_actions: KeyActionBreakdown[];
};

/** GET /participants/{id}: one participant's breakdown, per competency and key action. */
export type Breakdown = {
  participant: { id: string; ref: string; email: string | null; name: string; level: string };
  rating_source: RatingSource;
  status: Status | null;
  rule: string | null;
  params_digest: string | null;
  inputs_digest: string | null;
  reasons: string[];
  computed_at: string | null;
  colour_value: number;
  neutral_band: number;
  instruments: InstrumentBrief[];
  competencies: CompetencyBreakdown[];
};

export type IntegrationExport = { level?: string; participant_ids?: string[] };
