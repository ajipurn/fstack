import { Breadcrumb } from "@/components/pui/breadcrumb/breadcrumb";
import { Button, ButtonLink, IconButton } from "@/components/pui/button/button";
import { ConfirmDialog } from "@/components/pui/dialog/dialog";
import { Drawer, DrawerContent, useDrawerItem } from "@/components/pui/drawer/drawer";
import { SegmentedControl } from "@/components/pui/segmented-control/segmented-control";
import { DataTable, type DataTableColumn } from "@/components/pui/sortable-data-table/sortable-data-table";
import { Tooltip } from "@/components/pui/tooltip/tooltip";
import { useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { useCan } from "../../app/session";
import { count, dateTime, ms, percent, usd } from "../../lib/format";
import { useHealth } from "../../lib/hooks";
import { neighbours } from "../../lib/neighbours";
import { Card, CodeBlock, DetailSkeleton, Empty, Morph, PageHeader, PageSkeleton, Panel, SectionHeader, TablePager, useLocalTable } from "../../ui";
import { ArrowRotateRight, Check as Tick, ChevronDown, TrashBin, TriangleExclamation, Xmark } from "../../ui/icons";
import { candidateNames, describeCheck, modelLabel, versionLabel } from "./checks";
import { isGone, isMoving, useCancelEvalRun, useDeleteEvalRun, useEvalRun, useResumeEvalRun, useRunCase } from "./hooks";
import { AnswerChip, RunStatusChip } from "./RunStatusChip";
import type { Answer, AnswerBrief, CaseResult, EvalRunDetail } from "./types";

export function EvalRunPage() {
  const { evalId = "", runId = "" } = useParams();
  return <RunView key={runId} evalId={evalId} runId={runId} />;
}

const cost = (value: number | null) => (value === null ? <span className="text-muted">unpriced</span> : usd(value, { precise: true }));

function RunView({ evalId, runId }: { evalId: string; runId: string }) {
  const run = useEvalRun(runId);
  const cancel = useCancelEvalRun(runId);
  const remove = useDeleteEvalRun(evalId, runId);
  // Cancelling, resuming and deleting need evals.run.
  const canRun = useCan("evals.run");
  const worker = useHealth().data?.worker;
  const navigate = useNavigate();
  const [deleting, setDeleting] = useState(false);
  const back = `/evals/${encodeURIComponent(evalId)}`;

  if (run.isPending) return <PageSkeleton />;
  if (!run.data || isGone(run.error)) {
    return (
      <Empty
        title="Run not found"
        action={
          <ButtonLink size="sm" href={back} variant="secondary">
            Back to the eval
          </ButtonLink>
        }
      >
        It may have been deleted.
      </Empty>
    );
  }
  const r = run.data;
  const total = r.cases * r.candidates.length;
  const done = r.candidates.reduce((sum, one) => sum + one.graded, 0);

  return (
    <>
      <Breadcrumb className="mb-3" items={[{ label: "Evals", href: "/evals" }, { label: r.eval_name, href: back }, { label: "Run" }]} />
      <PageHeader
        title="Run"
        eyebrow={
          <span className="inline-flex items-center gap-2">
            <RunStatusChip status={r.status} /> {isMoving(r.status) ? `${count(done)} of ${count(total)} answers` : `Started ${dateTime(r.created_at)}`}
          </span>
        }
        description={
          <>
            {count(r.cases)} {r.cases === 1 ? "case" : "cases"}
            {r.judge_model && `, judged by ${r.judge_model}`}. <Morph>{count(r.usage.calls)}</Morph> model calls{isMoving(r.status) && " so far"}, {cost(r.usage.cost_usd)}.
          </>
        }
        actions={
          canRun && (
            <>
              <Button size="sm" variant="danger" onClick={() => setDeleting(true)}>
                <TrashBin /> Delete run
              </Button>
              {isMoving(r.status) && (
                <Button size="sm" variant="secondary" loading={cancel.isPending} onClick={() => cancel.mutate()}>
                  <Xmark /> Cancel run
                </Button>
              )}
            </>
          )
        }
      />
      <div className="space-y-6">
        {r.resumable && canRun && <ResumeCard run={r} missing={total - done} />}
        {r.status === "queued" && worker && !worker.online && (
          <p className="text-xs text-muted">
            The worker is offline: start it with <span className="mono">uv run tasks.py worker</span>.
          </p>
        )}
        {r.error && <CodeBlock title="Error" icon={<TriangleExclamation />} tone="danger" text={r.error} />}
        <Candidates run={r} />
        <Results run={r} />
      </div>
      <ConfirmDialog
        size="sm"
        open={deleting}
        onOpenChange={setDeleting}
        title="Delete this run?"
        description="Its answers go with it, and a run still going is cancelled first. Its calls stay in Usage."
        confirmLabel="Delete run"
        tone="danger"
        onConfirm={() => remove.mutateAsync().then(() => navigate(back))}
      />
    </>
  );
}

function ResumeCard({ run, missing }: { run: EvalRunDetail; missing: number }) {
  const resume = useResumeEvalRun(run.id);
  return (
    <Card className="flex flex-wrap items-start gap-3 p-4">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="text-sm font-medium">
          {count(missing)} {missing === 1 ? "answer is" : "answers are"} missing
        </div>
        <p className="text-xs text-muted">Resume asks only for what is missing: the answers here stay, and aren't paid for again.</p>
      </div>
      <Button size="sm" loading={resume.isPending} onClick={() => resume.mutate()}>
        <ArrowRotateRight /> Resume
      </Button>
    </Card>
  );
}

type Candidate = EvalRunDetail["candidates"][number];

/** How a candidate does against the first: "3 better, 1 worse". */
function against(one: Candidate) {
  if (!one.position) return "the first";
  if (!one.compared) return "—";
  const parts = [one.better && `${count(one.better)} better`, one.worse && `${count(one.worse)} worse`].filter(Boolean);
  return parts.join(", ") || "no change";
}

const CANDIDATE_COLUMNS: DataTableColumn<Candidate>[] = [
  {
    key: "candidate",
    header: "Candidate",
    pinned: true,
    className: "max-w-[10rem] sm:max-w-[22rem]",
    cell: (one) => (
      <div className="min-w-0">
        <div className="truncate font-medium">{versionLabel(one)}</div>
        <div className="mono truncate text-xs text-muted">
          {modelLabel(one)} · {one.provider}
        </div>
      </div>
    ),
  },
  {
    key: "passed",
    header: "Passed",
    numeric: true,
    className: "whitespace-nowrap",
    cell: (one) =>
      one.graded ? (
        <>
          <Morph>{`${count(one.passed)} of ${count(one.graded)}`}</Morph> <span className="ml-1 text-muted">{percent(one.passed / one.graded)}</span>
        </>
      ) : (
        "—"
      ),
  },
  {
    key: "change",
    header: "Against the first",
    numeric: true,
    className: "whitespace-nowrap",
    cell: (one) => <span className={one.worse ? "text-danger-ink" : "text-muted"}>{against(one)}</span>,
  },
  { key: "errors", header: "Errors", numeric: true, cell: (one) => (one.errors ? <span className="text-warn-ink">{count(one.errors)}</span> : 0) },
  { key: "latency", header: "Median latency", numeric: true, cell: (one) => (one.latency_ms === null ? "—" : ms(one.latency_ms)) },
  { key: "cost", header: "Cost", numeric: true, cell: (one) => (one.latency_ms === null ? "—" : cost(one.cost_usd)) },
];

function Candidates({ run }: { run: EvalRunDetail }) {
  const list = useLocalTable(run.candidates, CANDIDATE_COLUMNS, "eval-candidates");
  return (
    <section>
      <SectionHeader title="Candidates" meta="Cost is the answers' own, without the judge's" />
      <Panel footer={<TablePager label="Candidates pages" pager={list.pager} total={list.total} />}>
        <DataTable aria-label="Candidates" {...list.table} rowLabel={versionLabel} />
      </Panel>
    </section>
  );
}

type Show = "all" | "worse" | "better" | "failed";
const SHOWS: Record<Exclude<Show, "all">, (answer: AnswerBrief | null) => boolean> = {
  worse: (answer) => answer?.change === "worse",
  better: (answer) => answer?.change === "better",
  failed: (answer) => !!answer?.failed?.length,
};

const isWorse = (result: CaseResult) => result.answers.some(SHOWS.worse);

function resultColumns(names: string[], checks: number, moving: boolean): DataTableColumn<CaseResult>[] {
  return [
    {
      key: "case",
      header: "Case",
      pinned: true,
      className: "max-w-[10rem] sm:max-w-[26rem]",
      cell: (result) => (
        <div className="min-w-0">
          <div className="truncate font-medium">{result.name || `Case ${result.position}`}</div>
          <div className="mono truncate text-2xs text-faint">{result.preview}</div>
        </div>
      ),
    },
    ...names.map((name, n) => ({
      key: `candidate-${n}`,
      header: name,
      className: "whitespace-nowrap",
      cell: ({ answers }: CaseResult) => {
        const answer = answers[n];
        const change = answer?.change === "same" ? null : answer?.change;
        return (
          <span className="inline-flex items-center gap-2" title={answer?.error ?? undefined}>
            <AnswerChip answer={answer} moving={moving} />
            <span className="text-xs text-muted">
              {[change, checks > 1 && answer?.failed?.length ? `${answer.failed.length} of ${checks} checks` : null].filter(Boolean).join(", ")}
            </span>
          </span>
        );
      },
    })),
  ];
}

/** Every case with how each candidate did. Once the run rests, the cases a candidate does worse
 *  on than the first come first: those are the ones to read. */
function Results({ run }: { run: EvalRunDetail }) {
  const moving = isMoving(run.status);
  const [show, setShow] = useState<Show>("all");
  const [open, setOpen] = useState<string | null>(null);
  const names = candidateNames(run.candidates);
  const header = names.join("\n");
  const columns = useMemo(() => resultColumns(header.split("\n"), run.checks.length, moving), [header, run.checks.length, moving]);
  const rows = useMemo(() => {
    const kept = show === "all" ? run.results : run.results.filter((result) => result.answers.some(SHOWS[show]));
    return moving ? kept : [...kept].sort((a, b) => Number(isWorse(b)) - Number(isWorse(a)) || a.position - b.position);
  }, [run.results, show, moving]);
  const list = useLocalTable(rows, columns, "eval-results", show);
  const many = (kind: Exclude<Show, "all">) => run.results.filter((result) => result.answers.some(SHOWS[kind])).length;
  const compared = run.candidates.length > 1;
  // The last case opened stays on screen while the drawer slides out.
  const last = useDrawerItem(open);
  const shown = run.results.find((result) => result.id === last);
  const around = neighbours(
    rows.map((result) => result.id),
    last ?? "",
  );
  return (
    <section>
      <SectionHeader
        title="Cases"
        actions={
          <SegmentedControl<Show>
            size="sm"
            label="Show"
            value={show}
            onValueChange={setShow}
            options={[
              { value: "all", label: "All" },
              ...(compared
                ? [
                    { value: "worse" as const, label: `Worse · ${many("worse")}` },
                    { value: "better" as const, label: `Better · ${many("better")}` },
                  ]
                : []),
              { value: "failed", label: `Failed · ${many("failed")}` },
            ]}
          />
        }
      />
      <Panel footer={<TablePager label="Cases pages" pager={list.pager} total={list.total} />}>
        <DataTable
          aria-label="Cases"
          {...list.table}
          rowLabel={(result) => result.name || `Case ${result.position}`}
          onRowAction={(result) => setOpen(result.id)}
          empty={<Empty title={show === "all" ? "No cases" : `No ${show} cases`}>{show === "all" ? null : "Every case is under All."}</Empty>}
        />
      </Panel>
      <Drawer open={open !== null} onOpenChange={(next) => !next && setOpen(null)}>
        <DrawerContent
          title={shown ? shown.name || `Case ${shown.position}` : "Case"}
          description={around.position ? `${around.position} of ${around.total}` : undefined}
          width="44rem"
          actions={
            <>
              <Tooltip content="Previous case">
                <IconButton size="sm" variant="ghost" aria-label="Previous case" disabled={!around.prev} onClick={() => setOpen(around.prev)}>
                  <ChevronDown className="rotate-180" />
                </IconButton>
              </Tooltip>
              <Tooltip content="Next case">
                <IconButton size="sm" variant="ghost" aria-label="Next case" disabled={!around.next} onClick={() => setOpen(around.next)}>
                  <ChevronDown />
                </IconButton>
              </Tooltip>
            </>
          }
        >
          {shown && <CaseAnswers key={shown.id} run={run} row={shown} names={names} />}
        </DrawerContent>
      </Drawer>
    </section>
  );
}

function CaseAnswers({ run, row, names }: { run: EvalRunDetail; row: CaseResult; names: string[] }) {
  const moving = isMoving(run.status);
  const detail = useRunCase(run.id, row);
  if (!detail.data) return <DetailSkeleton />;
  const { variables, expected, answers } = detail.data;
  return (
    <div className="space-y-6">
      <div className="space-y-3">
        {Object.entries(variables).map(([name, text]) => (
          <CodeBlock key={name} title={name} text={text} />
        ))}
        {expected && <CodeBlock title="Expected answer" text={expected} />}
      </div>
      {answers.map((answer, n) => (
        <section key={run.candidates[n].id} aria-label={names[n]}>
          <SectionHeader title={names[n]} actions={<AnswerChip answer={answer && { ...answer, failed: failedOf(answer) }} moving={moving} />} />
          {answer && <AnswerDetail run={run} answer={answer} />}
        </section>
      ))}
    </div>
  );
}

const failedOf = ({ verdicts }: Answer) => verdicts && verdicts.flatMap((verdict, n) => (verdict.passed ? [] : [n]));

function AnswerDetail({ run, answer }: { run: EvalRunDetail; answer: Answer }) {
  return (
    <div className="space-y-3">
      {answer.error && <CodeBlock title="Error" icon={<TriangleExclamation />} tone="danger" text={answer.error} />}
      {answer.output !== null && <CodeBlock title="Answer" text={answer.output} badge={answer.latency_ms === null ? undefined : ms(answer.latency_ms)} />}
      {answer.verdicts && (
        <ul className="space-y-2 text-sm">
          {answer.verdicts.map((verdict, n) => (
            <li key={n} className="flex items-start gap-2">
              <span className={verdict.passed ? "text-ok" : "text-danger"}>
                {verdict.passed ? <Tick aria-label="Passed" /> : <Xmark aria-label="Failed" />}
              </span>
              <div className="min-w-0">
                <div className="break-words">{describeCheck(run.checks[n])}</div>
                {verdict.reason && <div className="break-words text-xs text-muted">{verdict.reason}</div>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
