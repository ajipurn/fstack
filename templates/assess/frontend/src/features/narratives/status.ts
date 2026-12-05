/** Pure helpers for the narratives pages: statuses, filters, labels and the report's layout. */
import type { PromptSummary } from "../../lib/types";
import type { Tone } from "../../ui";
import type {
  Coverage,
  DecidedBy,
  ExportRequest,
  ListName,
  Mark,
  Narrative,
  NarrativeView,
  Paragraph,
  Participant,
  PlannedUnit,
  Run,
  SectionKey,
  Summary,
} from "./types";

// ── the report's sections ───────────────────────────────────────────────────

/** Report order, as the backend's SECTIONS (services/narratives/selection.py). */
export const SECTIONS: { key: SectionKey; title: string; rule: string }[] = [
  { key: "strengths", title: "Strengths", rule: "Two best-rated competencies with a + or / key action." },
  { key: "development", title: "Development areas", rule: "Up to two low-rated competencies with a - key action." },
  { key: "advice", title: "Development advice", rule: "Advice for the development areas' - key actions." },
  { key: "competency_summary", title: "Competency summary", rule: "One paragraph per rated competency." },
  { key: "executive_summary", title: "Executive summary", rule: "Three paragraphs with the overall category." },
];
export const SECTION_TITLE = Object.fromEntries(SECTIONS.map((s) => [s.key, s.title])) as Record<SectionKey, string>;

export const LISTS: { key: ListName; title: string }[] = [
  { key: "strengths", title: "Strengths" },
  { key: "development", title: "Development" },
  { key: "advice", title: "Advice" },
];
export const LIST_TITLE = Object.fromEntries(LISTS.map((l) => [l.key, l.title])) as Record<ListName, string>;

export const MARK_LABEL: Record<Mark, string> = { "+": "Above expectations", "/": "Meets expectations", "-": "Below expectations" };
export const MARK_TONE: Record<Mark, Tone> = { "+": "ok", "/": "warn", "-": "danger" };

/** What placed a competency in its ranking (ranking.py's sort keys). */
export const DECIDED: Record<DecidedBy, string> = {
  rating: "rating",
  mean_score: "mean key action score",
  plus: "+ count",
  slash: "/ count",
  minus: "- count",
  order: "framework order",
};

/** A plan issue as a sentence: "unrated", "strengths_short", "unmarked:CODE", "activity_fallback:CODE", "no_category", "provisional". */
export function issueText(issue: string): string {
  const [kind, code] = issue.split(":", 2);
  switch (kind) {
    case "unrated":
      return "Some competencies have no rating: they are left out.";
    case "strengths_short":
      return "Fewer than two competencies have a + or / key action: the strengths section is shorter.";
    case "unmarked":
      return `${code} has no mark: it is left out of the paragraphs.`;
    case "activity_fallback":
      return `${code} has no activity phrase: the paragraph names it by its name.`;
    case "no_category":
      return "The mean rating falls in no rating level's band: the summary has no overall category.";
    case "provisional":
      return "Their ratings are provisional: an optional instrument's result is missing, and its weight went to the others.";
    default:
      return issue;
  }
}

// ── the participants board ──────────────────────────────────────────────────

export type StatusKind = "none" | "draft" | "approved" | "skipped";
export type NarrativeStatus = { kind: StatusKind; stale: boolean; running: boolean; newer: boolean; label: string; tone: Tone; hint: string };

/** A participant's narrative on the board: in the report, a draft, nothing yet, or nothing possible. */
export function narrativeStatus(summary: Summary | undefined): NarrativeStatus {
  const running = !!summary?.active_run;
  const approved = summary?.approved ?? null;
  const latest = summary?.latest ?? null;
  if (approved) {
    const newer = !!latest && latest.id !== approved.id;
    const stale = !!approved.stale;
    return {
      kind: "approved",
      stale,
      running,
      newer,
      label: stale ? "In report · stale" : "In report",
      tone: stale ? "warn" : "ok",
      hint: stale
        ? "In the report, but ratings, marks, the library or the language changed since it was generated."
        : newer
          ? "In the report. A newer draft is waiting for review."
          : "Approved for the report.",
    };
  }
  if (latest) {
    const stale = !!latest.stale;
    return {
      kind: "draft",
      stale,
      running,
      newer: false,
      label: stale ? "Draft · stale" : "Draft",
      tone: stale ? "warn" : "neutral",
      hint: stale ? "Its inputs changed since it was generated: generate it again." : "Generated, not approved yet.",
    };
  }
  if (summary?.skip) {
    return { kind: "skipped", stale: false, running, newer: false, label: "Can't generate", tone: "neutral", hint: summary.skip };
  }
  return { kind: "none", stale: false, running, newer: false, label: "Not generated", tone: "neutral", hint: "No narrative yet." };
}

/** What the board's Download menus offer: the approved or latest narratives, as XLSX or JSON. */
export const DOWNLOADS: { label: string; request: Pick<ExportRequest, "version" | "format"> }[] = [
  { label: "Approved narratives (XLSX)", request: { version: "approved", format: "xlsx" } },
  { label: "Approved narratives (JSON)", request: { version: "approved", format: "json" } },
  { label: "Latest drafts (XLSX)", request: { version: "latest", format: "xlsx" } },
  { label: "Latest drafts (JSON)", request: { version: "latest", format: "json" } },
];

export type StatusFilter = "all" | StatusKind | "stale";
export const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "none", label: "Not generated" },
  { value: "draft", label: "Draft" },
  { value: "approved", label: "In report" },
  { value: "stale", label: "Stale" },
  { value: "skipped", label: "Can't generate" },
];

export function matches(status: NarrativeStatus, filter: StatusFilter): boolean {
  if (filter === "all") return true;
  if (filter === "stale") return status.stale;
  return status.kind === filter;
}

/** How many participants each filter shows. */
export function filterCounts(statuses: NarrativeStatus[]): Record<StatusFilter, number> {
  const counts = Object.fromEntries(STATUS_FILTERS.map((f) => [f.value, 0])) as Record<StatusFilter, number>;
  for (const status of statuses) {
    for (const { value } of STATUS_FILTERS) if (matches(status, value)) counts[value] += 1;
  }
  return counts;
}

/** Participants a run can write: chosen, and not skipped for missing inputs. */
export function writable(ids: Iterable<string>, summaries: Record<string, Summary> | undefined): string[] {
  return [...ids].filter((id) => summaries?.[id] !== undefined && !summaries[id].skip);
}

/** Model calls a run of these participants makes (one per paragraph, before any correction). */
export function plannedCalls(ids: string[], summaries: Record<string, Summary> | undefined): number {
  return ids.reduce((sum, id) => sum + (summaries?.[id]?.calls ?? 0), 0);
}

export type CoverageState = { label: string; tone: Tone; hint: string; complete: boolean };

/** "2/3 rated · 7/8 marked", toned by how complete it is, with the missing codes as the hint. */
export function coverageState(coverage: Coverage): CoverageState {
  const { competencies: c, key_actions: k } = coverage;
  const label = `${c.rated}/${c.total} rated · ${k.marked}/${k.total} marked`;
  const complete = c.total > 0 && c.rated === c.total && k.marked === k.total;
  const missing = [...c.missing, ...k.missing];
  if (c.rated === 0 && k.marked === 0) return { label: "No ratings", tone: "neutral", hint: "Import a ratings workbook.", complete: false };
  return {
    label,
    tone: complete ? "ok" : "warn",
    hint: missing.length ? `No rating or mark yet: ${missing.join(", ")}` : "Every competency rated, every key action marked.",
    complete,
  };
}

/** Participants matching a search: ref, name or email, in any case. */
export function search(rows: Participant[], text: string): Participant[] {
  const needle = text.trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter((row) => [row.ref, row.name, row.email ?? ""].some((value) => value.toLowerCase().includes(needle)));
}

/** The rows of `page` (1-based) at `size` rows a page. */
export function pageRows<T>(rows: T[], page: number, size: number): T[] {
  const start = (Math.max(1, page) - 1) * size;
  return rows.slice(start, start + size);
}

// ── runs ────────────────────────────────────────────────────────────────────

export const RUN_TONE: Record<Run["status"], Tone> = {
  queued: "neutral",
  running: "info",
  succeeded: "ok",
  failed: "danger",
  interrupted: "warn",
  cancelled: "neutral",
};

export const isActive = (run: Pick<Run, "status">) => run.status === "queued" || run.status === "running";

/** A run that ended with participants left to write, and whose last run has returned. */
export const canRetry = (run: Pick<Run, "status" | "stopping">) =>
  (run.status === "failed" || run.status === "interrupted" || run.status === "cancelled") && !run.stopping;

/** Participants done of the run's total, from its counts. */
export function runProgress(run: Pick<Run, "counts">): { done: number; total: number } {
  const { queued = 0, succeeded = 0, failed = 0, skipped = 0 } = run.counts;
  return { done: succeeded + failed + skipped, total: queued + succeeded + failed + skipped };
}

// ── the participant's narrative ─────────────────────────────────────────────

/** One paragraph's place: the plan's unit for it now, and the paragraph written for it. */
export type Slot = { key: string; section: SectionKey; slot: number; unit?: PlannedUnit; paragraph?: Paragraph };

/** Each section's slots in report order: today's plan and what `narrative` holds, matched by section and slot. */
export function slots(view: Pick<NarrativeView, "sections">, narrative: Narrative | null): Map<SectionKey, Slot[]> {
  const out = new Map<SectionKey, Slot[]>(SECTIONS.map((s) => [s.key, []]));
  const byKey = new Map<string, Slot>();
  const place = (section: SectionKey, slot: number) => {
    const key = `${section}:${slot}`;
    let entry = byKey.get(key);
    if (!entry) {
      entry = { key, section, slot };
      byKey.set(key, entry);
      out.get(section)?.push(entry);
    }
    return entry;
  };
  for (const unit of view.sections) place(unit.section, unit.slot).unit = unit;
  for (const paragraph of narrative?.paragraphs ?? []) place(paragraph.section, paragraph.slot).paragraph = paragraph;
  for (const list of out.values()) list.sort((a, b) => a.slot - b.slot);
  return out;
}

/** The narrative a page shows first: the latest, unless only an approved one exists. */
export function shownNarrative(view: Pick<NarrativeView, "narratives">, which: "latest" | "approved"): Narrative | null {
  const { latest, approved } = view.narratives;
  return which === "approved" ? (approved ?? latest) : (latest ?? approved);
}

/** A paragraph written about another competency than today's plan picks for its slot. */
export const moved = (slot: Slot) =>
  !!slot.unit && !!slot.paragraph && (slot.unit.competency_code ?? null) !== (slot.paragraph.competency_code ?? null);

// ── prompts ─────────────────────────────────────────────────────────────────

/** Each section's prompt that a run can't use yet: missing (never seeded) or without a published version. */
export function promptProblems(prompts: PromptSummary[] | undefined): { key: string; problem: string }[] {
  if (!prompts) return [];
  return SECTIONS.flatMap(({ key }) => {
    const name = `narrative_${key}`;
    const prompt = prompts.find((p) => p.key === name);
    if (!prompt) return [{ key: name, problem: "missing: add it with uv run tasks.py seed" }];
    if (!prompt.active_version_id) return [{ key: name, problem: "has no published version" }];
    return [];
  });
}
