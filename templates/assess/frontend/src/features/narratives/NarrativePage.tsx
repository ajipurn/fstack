import { ArrowDownToLine, ArrowLeft, ArrowRotateLeft, ChevronDown, ChevronRight, Code, PencilToLine, Play, TriangleExclamation, Xmark } from "@gravity-ui/icons";
import { useState, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { ApiError } from "../../lib/api";
import { count, dateTime } from "../../lib/format";
import {
  Button,
  buttonClass,
  Card,
  Chip,
  cn,
  CodeBlock,
  ConfirmDialog,
  Dialog,
  Disclosure,
  Empty,
  Menu,
  PageHeader,
  Segmented,
  Skeleton,
  Spinner,
  Textarea,
  Tooltip,
} from "../../ui";
import { ParticipantTabs } from "../integration/ParticipantTabs";
import { useApproval, useEditParagraph, useExport, useNarrative, useNarrativeSettings, usePayloads, useRunAction } from "./hooks";
import { Facts, MarkDot, Problems } from "./parts";
import { useAsReviewer, type As } from "./reviewer";
import { ReviewerButton, ReviewerDialog } from "./ReviewerDialog";
import { GenerateDialog } from "./runs";
import { DECIDED, issueText, LIST_TITLE, moved, SECTIONS, shownNarrative, slots, type Slot } from "./status";
import type { ExportRequest, Narrative, NarrativeView, RankRow, Ranking } from "./types";

/** A participant's narrative: what it is written from, each section's paragraphs, review and approval;
 *  with instruments, a Ratings tab beside it (what integration computed for them). */
export function NarrativePage() {
  const id = useParams().id ?? "";
  const query = useNarrative(id);
  if (query.isError && !query.data) {
    const missing = query.error instanceof ApiError && query.error.status === 404;
    return (
      <Empty title={missing ? "No such participant" : "Can't read the narrative"} action={<BackLink />}>
        {query.error.message}
      </Empty>
    );
  }
  if (!query.data) {
    return (
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <Skeleton className="h-[32rem]" />
        <div className="space-y-4">
          <Skeleton className="h-36" />
          <Skeleton className="h-48" />
        </div>
      </div>
    );
  }
  return <NarrativeBody view={query.data} />;
}

function BackLink() {
  return (
    <Link to="/participants" className="inline-flex items-center gap-1 rounded text-xs font-medium text-muted outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-accent">
      <ArrowLeft className="size-3" aria-hidden="true" /> Participants
    </Link>
  );
}

function NarrativeBody({ view }: { view: NarrativeView }) {
  const { reviewer, as, change, dialog } = useAsReviewer();
  const settings = useNarrativeSettings();
  const runAction = useRunAction();
  const exporter = useExport();
  const [which, setWhich] = useState<"latest" | "approved">("latest");
  const [generating, setGenerating] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [preview, setPreview] = useState<{ section?: string; slot?: number } | null>(null);
  const { latest, approved } = view.narratives;
  const two = !!latest && !!approved && latest.id !== approved.id;
  const narrative = shownNarrative(view, two ? which : "latest");
  const groups = slots(view, narrative);
  const rows = new Map((view.ranking?.order ?? []).map((row) => [row.code, row]));
  const skipped = new Map(view.skipped.map((entry) => [entry.section, entry.reason]));
  const language = settings.data?.languages.find((entry) => entry.code === view.language)?.name ?? view.language;
  const running = view.active_runs;
  const person = view.participant;
  // Cancelling stops a run for everyone in it: say so when it writes others too.
  const others = running.reduce((sum, run) => sum + Math.max(0, run.participants - 1), 0);
  const cancel = () => as((name) => running.forEach((run) => runAction.mutate({ id: run.id, action: "cancel", reviewer: name }, { onSuccess: () => setCancelling(false) })));
  const download = (request: Pick<ExportRequest, "version" | "format">) =>
    exporter.mutate({ level: view.level, participant_ids: [person.id], ...request });
  const stored = !!(latest || approved);

  return (
    <>
      <div className="mb-3">
        <BackLink />
      </div>
      <PageHeader
        eyebrow="Narrative"
        title={person.name}
        description={`${person.ref} · ${view.level} · written in ${language}`}
        actions={
          <>
            <ReviewerButton reviewer={reviewer} onPress={change} />
            {!view.skip && (
              <Button onPress={() => setPreview({})}>
                <Code /> Model input
              </Button>
            )}
            {stored && (
              <Menu
                trigger={
                  <Button pending={exporter.isPending}>
                    <ArrowDownToLine /> Download <ChevronDown />
                  </Button>
                }
                items={[
                  { label: "In the report (JSON)", disabled: !approved, onSelect: () => download({ version: "approved", format: "json" }) },
                  { label: "In the report (XLSX)", disabled: !approved, onSelect: () => download({ version: "approved", format: "xlsx" }) },
                  { label: "Latest draft (JSON)", disabled: !latest, onSelect: () => download({ version: "latest", format: "json" }) },
                  { label: "Latest draft (XLSX)", disabled: !latest, onSelect: () => download({ version: "latest", format: "xlsx" }) },
                ]}
              />
            )}
            {running.length > 0 ? (
              <Button variant="ghost" pending={runAction.isPending} onPress={() => (others ? setCancelling(true) : cancel())}>
                <Xmark /> Cancel the run
              </Button>
            ) : (
              <Button variant="primary" isDisabled={!!view.skip} onPress={() => as(() => setGenerating(true))}>
                <Play /> {latest ? "Generate again" : "Generate"}
              </Button>
            )}
          </>
        }
      />

      <ParticipantTabs participantId={person.id}>
        {view.skip && (
          <Card role="status" className={cn("flex flex-wrap items-center justify-between gap-3 px-4 py-3", stored && "mb-4")}>
            <span className="flex min-w-0 items-start gap-2 text-ink-2">
              <TriangleExclamation className="mt-0.5 size-3.5 shrink-0 text-warn" aria-hidden="true" />
              <span>
                {view.skip}
                {stored && " Nothing can be generated for them until then; what was written before is below."}
              </span>
            </span>
            {!stored && (
              <Link to="/participants" className={buttonClass({ size: "sm" })}>
                Back to participants
              </Link>
            )}
          </Card>
        )}
        {(!view.skip || stored) && (
          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
            <div className="min-w-0 space-y-3">
              {running.length > 0 && (
                <Card role="status" className="flex items-center gap-2 px-4 py-3 text-sm text-info-ink">
                  <Spinner />
                  Generating: this page updates as the run saves the narrative.
                </Card>
              )}
              {two && (
                <Segmented
                  size="sm"
                  aria-label="Narrative shown"
                  value={which}
                  onChange={setWhich}
                  options={[
                    { value: "latest", label: "Latest draft" },
                    { value: "approved", label: "In the report" },
                  ]}
                />
              )}
              <article aria-label="Narrative" className="card overflow-hidden p-0">
                {SECTIONS.map((section) => {
                  const list = groups.get(section.key) ?? [];
                  return (
                    <section key={section.key} aria-labelledby={`section-${section.key}`} className="border-b border-line px-5 py-5 last:border-b-0 sm:px-6">
                      <div className="mb-4 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                        <h2 id={`section-${section.key}`} className="text-2xs font-semibold tracking-[0.08em] text-muted uppercase">
                          {section.title}
                        </h2>
                        <span className="text-xs text-faint">{section.rule}</span>
                      </div>
                      {list.length === 0 ? (
                        <p className="text-sm text-muted">{view.skip ? "Nothing written for this section." : (skipped.get(section.key) ?? "Nothing planned for this section.")}</p>
                      ) : (
                        <div className="space-y-7">
                          {list.map((slot) => (
                            <SlotView
                              key={slot.key}
                              slot={slot}
                              row={rows.get(slot.unit?.competency_code ?? slot.paragraph?.competency_code ?? "")}
                              narrative={narrative}
                              planned={!view.skip}
                              as={as}
                              onPreview={() => setPreview({ section: slot.section, slot: slot.slot })}
                            />
                          ))}
                        </div>
                      )}
                    </section>
                  );
                })}
              </article>
            </div>
            <aside className="space-y-4 lg:sticky lg:top-[calc(var(--shell-top)+1.75rem)]">
              <ReportCard view={view} as={as} onRetry={(runId) => as((name) => runAction.mutate({ id: runId, action: "retry", reviewer: name }))} retrying={runAction.isPending} />
              {view.ranking && <SelectionCard view={view} ranking={view.ranking} />}
              {!view.skip && <PlanCard view={view} />}
            </aside>
          </div>
        )}
      </ParticipantTabs>

      <ConfirmDialog
        open={cancelling}
        onOpenChange={setCancelling}
        title="Stop the run for everyone in it?"
        description={`The run writes ${count(others)} other ${others === 1 ? "participant" : "participants"} too, and cancelling stops it for all of them. Narratives already written are kept; Retry writes the rest later.`}
        confirmLabel="Stop the run"
        destructive
        pending={runAction.isPending}
        onConfirm={cancel}
      />

      <GenerateDialog
        open={generating}
        onOpenChange={setGenerating}
        level={view.level}
        participantIds={[person.id]}
        calls={view.calls}
        reviewer={reviewer}
      />
      <PreviewDialog participantId={person.id} target={preview} onClose={() => setPreview(null)} />
      <ReviewerDialog {...dialog} />
    </>
  );
}

// ── one paragraph ───────────────────────────────────────────────────────────

function RatingChip({ row }: { row: RankRow | undefined }) {
  if (!row) return null;
  if (row.rating === null) return <Chip outline>not rated</Chip>;
  return <Chip tone={row.role === "strength" ? "ok" : row.role === "development" ? "danger" : "neutral"}>{row.rating_label}</Chip>;
}

function SlotView({
  slot,
  row,
  narrative,
  planned,
  as,
  onPreview,
}: {
  slot: Slot;
  row: RankRow | undefined;
  narrative: Narrative | null;
  /** Whether there is a plan today (no skip) to hold the paragraph against. */
  planned: boolean;
  as: As;
  onPreview: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const paragraph = slot.paragraph;
  const unit = slot.unit;
  const name = unit?.competency_name ?? paragraph?.competency_name ?? (slot.section === "executive_summary" ? "Overall" : "");
  const shifted = moved(slot);
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="font-semibold text-ink">{name}</h3>
        {slot.section !== "executive_summary" && <RatingChip row={row} />}
        {paragraph?.edited !== null && paragraph?.edited !== undefined && (
          <Chip tone="info" outline>
            edited by {paragraph.edited_by}
          </Chip>
        )}
        {shifted && <Chip tone="danger">today’s plan picks {unit?.competency_name}</Chip>}
        {!shifted && paragraph?.stale && <Chip tone="warn">inputs changed</Chip>}
        {planned && !unit && paragraph && <Chip tone="warn">not in today’s plan</Chip>}
        <span className="ml-auto flex items-center gap-0.5">
          {paragraph && narrative && (
            <Button size="xs" variant="ghost" onPress={() => as(() => setEditing(true))}>
              <PencilToLine /> Edit
            </Button>
          )}
          {unit && (
            <Tooltip content="What the model receives for this paragraph">
              <Button size="xs" variant="ghost" icon aria-label={`Model input: ${name}`} onPress={onPreview}>
                <Code />
              </Button>
            </Tooltip>
          )}
        </span>
      </div>

      {paragraph ? (
        <div className="max-w-[72ch] space-y-3 leading-[1.7] text-pretty text-ink">
          {paragraph.text.split(/\n{2,}/).map((part, index) => (
            <p key={index}>{part}</p>
          ))}
        </div>
      ) : (
        <p className="rounded-md border border-dashed border-line-2 px-3.5 py-3 text-sm text-muted">Not generated yet.</p>
      )}

      {paragraph && paragraph.points.length > 0 && (
        <Disclosure className="mt-2" title={`Written from ${count(paragraph.points.length)} library ${paragraph.points.length === 1 ? "item" : "items"}`}>
          <ol className="space-y-2">
            {paragraph.points.map((point) => (
              <li key={point.point_no} className="flex gap-2.5 text-xs">
                <MarkDot mark={point.mark} />
                <span className="min-w-0">
                  <span className="font-medium text-ink-2">{point.key_actions.map((action) => action.activity).join(", ") || "—"}</span>
                  <span className="text-muted">
                    {" "}
                    — {LIST_TITLE[point.list]} {point.item_no}: {point.text}
                  </span>
                </span>
              </li>
            ))}
          </ol>
          <p className="mt-2.5 text-xs text-faint">
            {paragraph.prompt_key} v{paragraph.prompt_version} · {count(paragraph.calls)} {paragraph.calls === 1 ? "call" : "calls"}
          </p>
        </Disclosure>
      )}
      {!paragraph && unit && unit.key_actions.length > 0 && (
        <Disclosure className="mt-2" title={`Will be written from ${count(unit.key_actions.length)} key ${unit.key_actions.length === 1 ? "action" : "actions"}`}>
          <ol className="space-y-1.5">
            {unit.key_actions.map((action) => (
              <li key={action.code} className="flex gap-2.5 text-xs">
                <MarkDot mark={action.mark} />
                <span className="min-w-0 font-medium text-ink-2">
                  {action.activity}
                  {action.activity_fallback && <span className="font-normal text-warn-ink"> (no activity phrase: its name)</span>}
                </span>
              </li>
            ))}
          </ol>
          <p className="mt-2.5 text-xs text-faint">
            The model picks from {Object.entries(unit.offered).map(([list, n]) => `${count(n ?? 0)} ${LIST_TITLE[list as keyof typeof LIST_TITLE].toLowerCase()}`).join(" and ")} items.
          </p>
        </Disclosure>
      )}
      {editing && paragraph && narrative && <EditDialog narrative={narrative} section={slot.section} slot={slot.slot} title={name} as={as} onClose={() => setEditing(false)} />}
    </div>
  );
}

// ── rail ────────────────────────────────────────────────────────────────────

function RailCard({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="card px-4 py-3.5">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h2 className="text-xs font-medium text-muted">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function ReportCard({ view, as, onRetry, retrying }: { view: NarrativeView; as: As; onRetry: (runId: string) => void; retrying: boolean }) {
  const approval = useApproval();
  const [confirm, setConfirm] = useState<Narrative | null>(null);
  const { latest, approved } = view.narratives;
  const older = approved && latest && approved.id !== latest.id ? approved : null;
  const problem = view.last_problem;
  const act = (narrative: Narrative, on: boolean, acknowledge = false) =>
    as((name) =>
      approval.mutate(
        { id: narrative.id, approved: on, revision: narrative.revision, acknowledge_stale: acknowledge, reviewer: name },
        { onSuccess: () => setConfirm(null) },
      ),
    );
  return (
    <RailCard title="In the report">
      {!latest ? (
        <p className="text-sm text-muted">Not generated yet.</p>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-ink">Latest</span>
            {latest.status === "approved" ? <Chip tone="ok">In the report</Chip> : <Chip outline>Draft</Chip>}
          </div>
          <p className="text-xs text-muted">
            <span className="mono">{latest.model}</span> · {dateTime(latest.created_at)}
          </p>
          {latest.status === "approved" && latest.approved_by && (
            <p className="text-xs text-muted">
              Approved by {latest.approved_by} · {dateTime(latest.approved_at)}
            </p>
          )}
          {latest.stale && (
            <p className="text-xs text-warn-ink">
              {latest.inputs_changed ? "Ratings, marks or the rules changed since it was generated." : "The library, a rating label or the language changed since it was generated."}
            </p>
          )}
          {latest.status === "approved" ? (
            <Button size="sm" variant="ghost" block pending={approval.isPending} onPress={() => act(latest, false)}>
              Withdraw from the report
            </Button>
          ) : (
            <Button size="sm" variant="primary" block pending={approval.isPending} onPress={() => (latest.stale ? setConfirm(latest) : act(latest, true))}>
              Approve for the report
            </Button>
          )}
        </div>
      )}
      {older && (
        <div className="mt-3 space-y-2 border-t border-line pt-3 text-xs text-muted">
          <p>
            An older narrative from {dateTime(older.created_at)} is in the report{older.stale ? ", and its inputs changed since" : ""}. Approving the latest replaces it.
          </p>
          <Button size="xs" variant="ghost" pending={approval.isPending} onPress={() => act(older, false)}>
            Withdraw it
          </Button>
        </div>
      )}
      {problem && (
        <div className="mt-3 border-t border-line pt-3 text-xs">
          <p className="text-warn-ink">
            The last run {problem.status === "failed" ? "failed for this participant" : "skipped this participant"}
            {problem.reason ? `: ${problem.reason}` : "."}
          </p>
          {problem.status === "failed" && (
            <Button size="xs" className="mt-2" pending={retrying} onPress={() => onRetry(problem.run_id)}>
              <ArrowRotateLeft /> Retry the run
            </Button>
          )}
        </div>
      )}
      <ConfirmDialog
        open={!!confirm}
        onOpenChange={(next) => !next && setConfirm(null)}
        title="Approve a narrative whose inputs changed?"
        description="Its ratings, marks, the library, a rating label or the language changed after it was generated. Generate it again to write it from today's inputs, or approve it as it is."
        confirmLabel="Approve anyway"
        pending={approval.isPending}
        onConfirm={() => confirm && act(confirm, true, true)}
      />
    </RailCard>
  );
}

function SelectionCard({ view, ranking }: { view: NarrativeView; ranking: Ranking }) {
  const [open, setOpen] = useState(false);
  const picked = ranking.order
    .filter((row) => row.role)
    .sort((a, b) => (a.role === b.role ? (a.slot ?? 0) - (b.slot ?? 0) : a.role === "strength" ? -1 : 1));
  return (
    <RailCard title="Competency selection">
      {picked.length ? (
        <ul className="space-y-2">
          {picked.map((row) => (
            <li key={row.code} className="flex items-start gap-2">
              <span className="min-w-0 flex-1 leading-5 text-ink-2">{row.name}</span>
              <Chip tone={row.role === "strength" ? "ok" : "danger"} className="shrink-0">
                {row.role === "strength" ? "Strength" : "Development"} {row.slot}
              </Chip>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">No competency qualifies for strengths or development.</p>
      )}
      {view.category && (
        <p className="mt-3 border-t border-line pt-3 text-xs text-muted">
          Overall: <span className="font-medium text-ink">{view.category.label ?? "no category"}</span>
          {view.category.interpretation && <span> · {view.category.interpretation}</span>}
        </p>
      )}
      <Button size="xs" variant="ghost" className="mt-2 -ml-2" onPress={() => setOpen(true)}>
        All {count(ranking.order.length)} competencies and why <ChevronRight />
      </Button>
      <RankingDialog open={open} onOpenChange={setOpen} ranking={ranking} />
    </RailCard>
  );
}

function PlanCard({ view }: { view: NarrativeView }) {
  return (
    <RailCard title="Plan">
      <Facts
        className="text-xs"
        items={[
          ["Calls", `${count(view.calls)} (one per paragraph)`],
          ["Rules", `${view.rules.ranking} · ${view.rules.selection}`],
        ]}
      />
      {view.issues.length > 0 && (
        <ul className="mt-3 space-y-1 border-t border-line pt-3 text-xs text-warn-ink">
          {view.issues.map((issue) => (
            <li key={issue}>{issueText(issue)}</li>
          ))}
        </ul>
      )}
    </RailCard>
  );
}

// ── dialogs ─────────────────────────────────────────────────────────────────

function Marks({ row }: { row: RankRow }) {
  const parts = [
    [row.plus, "+", "text-ok-ink"],
    [row.slash, "/", "text-warn-ink"],
    [row.minus, "-", "text-danger-ink"],
  ] as const;
  return (
    <span role="img" className="inline-flex gap-2 tabular-nums" aria-label={`${row.plus} plus, ${row.slash} slash, ${row.minus} minus, ${row.unmarked} not marked`}>
      {parts.map(([n, mark, tone]) => (
        <span key={mark} className={cn(n ? tone : "text-faint")}>
          {n}
          {mark}
        </span>
      ))}
      {row.unmarked > 0 && <span className="text-faint">{row.unmarked}?</span>}
    </span>
  );
}

function RankingDialog({ open, onOpenChange, ranking }: { open: boolean; onOpenChange: (open: boolean) => void; ranking: Ranking }) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      width="48rem"
      title="Competency selection"
      description={`Rule ${ranking.rule}. Strengths: the two best-rated competencies with a + or / key action (then mean score, + count, / count, framework order). Development: up to two rated low with a - key action, lowest first. “Decided by” is what set it apart from the next candidate.`}
    >
      <div className="table-wrap -mx-1">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Competency</th>
              <th scope="col">Rating</th>
              <th scope="col">Key actions</th>
              <th scope="col" className="num">
                Mean score
              </th>
              <th scope="col">Candidate for</th>
              <th scope="col">Picked</th>
              <th scope="col">Decided by</th>
            </tr>
          </thead>
          <tbody>
            {ranking.order.map((row) => (
              <tr key={row.code}>
                <td className={cn("font-medium", row.role ? "text-ink" : "text-ink-2")}>
                  {row.name} <span className="mono text-2xs text-muted">{row.code}</span>
                </td>
                <td className="text-ink-2">{row.rating === null ? <span className="text-faint">not rated</span> : row.rating_label}</td>
                <td>
                  <Marks row={row} />
                </td>
                <td className="num text-ink-2">{row.mean_score === null ? "—" : row.mean_score.toFixed(2)}</td>
                <td className="text-xs text-ink-2">{[row.strength_candidate && "strengths", row.development_candidate && "development"].filter(Boolean).join(", ") || <span className="text-faint">—</span>}</td>
                <td>
                  {row.role ? (
                    <Chip tone={row.role === "strength" ? "ok" : "danger"}>
                      {row.role === "strength" ? "Strength" : "Development"} {row.slot}
                    </Chip>
                  ) : (
                    <span className="text-faint">—</span>
                  )}
                </td>
                <td className="text-xs text-muted">{row.decided_by ? DECIDED[row.decided_by] : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {ranking.issues.length > 0 && (
        <ul className="mt-3 space-y-1 text-xs text-warn-ink">
          {ranking.issues.map((issue) => (
            <li key={issue}>{issueText(issue)}</li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

function EditDialog({ narrative, section, slot, title, as, onClose }: { narrative: Narrative; section: Slot["section"]; slot: number; title: string; as: As; onClose: () => void }) {
  const edit = useEditParagraph();
  const paragraph = narrative.paragraphs.find((p) => p.section === section && p.slot === slot);
  const current = paragraph?.text ?? "";
  const [value, setValue] = useState(current);
  const save = (text: string | null) =>
    as((name) => edit.mutate({ id: narrative.id, section, slot, text, revision: narrative.revision, reviewer: name }, { onSuccess: onClose }));
  return (
    <Dialog
      open
      onOpenChange={(next) => !next && !edit.isPending && onClose()}
      width="42rem"
      title={`${title} · ${SECTIONS.find((s) => s.key === section)?.title ?? section}`}
      description={
        section === "executive_summary"
          ? "The report uses this text; a blank line separates its paragraphs. The generated text is kept, so you can restore it."
          : "The report uses this text, as one paragraph. The generated text is kept, so you can restore it."
      }
      footer={
        <>
          {paragraph?.edited !== null && paragraph?.edited !== undefined && (
            <Button variant="ghost" className="mr-auto" isDisabled={edit.isPending} onPress={() => save(null)}>
              <ArrowRotateLeft /> Restore generated
            </Button>
          )}
          <Button isDisabled={edit.isPending} onPress={onClose}>
            Cancel
          </Button>
          <Button variant="primary" pending={edit.isPending} isDisabled={!value.trim() || value === current} onPress={() => save(value)}>
            Save
          </Button>
        </>
      }
    >
      <Textarea aria-label="Paragraph" rows={12} value={value} onChange={(event) => setValue(event.target.value)} className="leading-relaxed" />
      {edit.error && (
        <div className="mt-3">
          <Problems error={edit.error} title="Not saved" />
        </div>
      )}
    </Dialog>
  );
}

function PreviewDialog({ participantId, target, onClose }: { participantId: string; target: { section?: string; slot?: number } | null; onClose: () => void }) {
  const query = usePayloads(participantId, !!target);
  const paragraphs = (query.data?.paragraphs ?? []).filter((p) => !target?.section || (p.section === target.section && p.slot === target.slot));
  return (
    <Dialog
      open={!!target}
      onOpenChange={(next) => !next && onClose()}
      width="46rem"
      title="Model input"
      description="Each paragraph's input exactly as a run would send it now. The app never puts the participant's name, email or ref in it (the report adds the name); the assessor's note goes as written."
    >
      {query.isPending ? (
        <Skeleton className="h-48" />
      ) : query.isError ? (
        <Problems error={query.error} title="Can't read the model input" />
      ) : !paragraphs.length ? (
        <p className="text-sm text-muted">{query.data?.skip ?? "Nothing to send."}</p>
      ) : (
        <div className="space-y-3">
          {paragraphs.map((p) => (
            <CodeBlock
              key={`${p.section}-${p.slot}`}
              title={`${p.title} ${p.slot}${p.competency_code ? ` · ${p.competency_code}` : ""}`}
              badge={<Chip outline>digest {p.digest.slice(0, 10)}</Chip>}
              text={JSON.stringify(p.payload, null, 2)}
            />
          ))}
        </div>
      )}
    </Dialog>
  );
}
