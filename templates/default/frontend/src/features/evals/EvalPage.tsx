import { Breadcrumb } from "@/components/pui/breadcrumb/breadcrumb";
import { Button, ButtonLink } from "@/components/pui/button/button";
import { ConfirmDialog } from "@/components/pui/dialog/dialog";
import { DataTable, type DataTableColumn } from "@/components/pui/sortable-data-table/sortable-data-table";
import { Tooltip } from "@/components/pui/tooltip/tooltip";
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { useCan } from "../../app/session";
import { ago, count, usd } from "../../lib/format";
import { useProviders } from "../../lib/hooks";
import {
  Empty,
  PageHeader,
  PageSkeleton,
  Panel,
  SectionHeader,
  SelectionBar,
  TablePager,
  useColumnWidths,
  useLocalTable,
  usePager,
  type Ticks,
} from "../../ui";
import { ArrowUpFromLine, PencilToSquare, Play, Plus, TrashBin } from "../../ui/icons";
import { CaseDialog, ImportDialog } from "./CaseDialogs";
import { caseLabel, describeCheck, modelLabel, variablesOf, versionLabel } from "./checks";
import { EvalDialog } from "./EvalDialog";
import { useDeleteCases, useDeleteEval, useEval, useEvalCases, useEvalRuns } from "./hooks";
import { RunDialog } from "./RunDialog";
import { RunStatusChip } from "./RunStatusChip";
import type { Eval, EvalCase, EvalRunSummary } from "./types";

export function EvalPage() {
  const { evalId = "" } = useParams();
  const item = useEval(evalId);
  if (item.isPending) return <PageSkeleton />;
  if (!item.data) {
    return (
      <Empty
        title="Eval not found"
        action={
          <ButtonLink size="sm" href="/evals" variant="secondary">
            All evals
          </ButtonLink>
        }
      >
        It may have been deleted.
      </Empty>
    );
  }
  return <EvalView key={item.data.id} item={item.data} />;
}

function EvalView({ item }: { item: Eval }) {
  const canEdit = useCan("evals.edit");
  const canRun = useCan("evals.run");
  const canViewProviders = useCan("providers.view");
  const canViewPrompts = useCan("prompts.view");
  const cases = useEvalCases(item.id);
  const remove = useDeleteEval(item.id);
  const navigate = useNavigate();
  const [open, setOpen] = useState<"edit" | "delete" | null>(null);
  const close = () => setOpen(null);

  return (
    <>
      <Breadcrumb className="mb-3" items={[{ label: "Evals", href: "/evals" }, { label: item.name }]} />
      <PageHeader
        title={item.name}
        eyebrow={
          canViewPrompts ? (
            <Link to={`/prompts/${encodeURIComponent(item.prompt_key)}`} className="underline">
              {item.prompt.name}
            </Link>
          ) : (
            item.prompt.name
          )
        }
        description={item.description || undefined}
        actions={
          <>
            {canEdit && (
              <>
                <Button size="sm" variant="danger" onClick={() => setOpen("delete")}>
                  <TrashBin /> Delete eval
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setOpen("edit")}>
                  <PencilToSquare /> Edit eval
                </Button>
              </>
            )}
            {canRun && (canViewProviders ? <RunEval item={item} cases={cases.data?.length} /> : <RunButton blocked="Your role can't see providers" />)}
          </>
        }
      />
      <Panel title="An answer passes when" className="mb-6" bodyClassName="px-4 py-3">
        {item.checks.length ? (
          <ul className="space-y-1.5 text-sm">
            {item.checks.map((check, n) => (
              <li key={n} className="flex items-baseline gap-2">
                <span className="w-14 shrink-0 text-xs text-muted">{check.kind === "judge" ? "Judge" : "Rule"}</span>
                <span className="min-w-0 break-words">{describeCheck(check)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted">No checks yet. Edit the eval to say what makes an answer pass.</p>
        )}
      </Panel>
      <Cases item={item} canEdit={canEdit} />
      <Runs evalId={item.id} />
      {open === "edit" && <EvalDialog item={item} onClose={close} />}
      <ConfirmDialog
        size="sm"
        open={open === "delete"}
        onOpenChange={(next) => !next && close()}
        title={`Delete ${item.name}?`}
        description="Its cases and runs go with it. The runs' calls stay in Usage."
        confirmLabel="Delete eval"
        tone="danger"
        onConfirm={() => remove.mutateAsync().then(() => navigate("/evals"))}
      />
    </>
  );
}

/** `blocked` says why a run can't start yet: the button tells, instead of failing. */
function RunButton({ blocked, onClick }: { blocked: string | null; onClick?: () => void }) {
  return (
    <Tooltip content={blocked} disabled={!blocked}>
      <span>
        <Button size="sm" disabled={blocked !== null} onClick={onClick}>
          <Play /> Run eval
        </Button>
      </span>
    </Tooltip>
  );
}

function RunEval({ item, cases }: { item: Eval; cases: number | undefined }) {
  const [open, setOpen] = useState(false);
  const providers = useProviders();
  const enabled = (providers.data ?? []).filter((provider) => provider.enabled);
  const blocked =
    cases === undefined || !providers.data
      ? "" // still loading
      : !cases
        ? "Add a case first"
        : !item.checks.length
          ? "Add a check first"
          : !enabled.length
            ? "Connect a provider first"
            : null;
  return (
    <>
      <RunButton blocked={blocked} onClick={() => setOpen(true)} />
      {open && blocked === null && <RunDialog item={item} cases={cases ?? 0} providers={enabled} onClose={() => setOpen(false)} />}
    </>
  );
}

function caseColumns(variables: string[]): DataTableColumn<EvalCase>[] {
  return [
    {
      key: "case",
      header: "Case",
      pinned: true,
      className: "max-w-[10rem] truncate sm:max-w-[18rem]",
      sortValue: (item) => item.position,
      cell: (item) => <span className="font-medium">{caseLabel(item)}</span>,
    },
    ...variables.map((name) => ({
      key: `var-${name}`,
      header: name,
      className: "max-w-[20rem] truncate",
      sortValue: (item: EvalCase) => item.variables[name],
      cell: (item: EvalCase) =>
        name in item.variables ? <span className="text-xs text-ink-2">{item.variables[name] || "—"}</span> : <span className="text-xs text-warn-ink">missing</span>,
    })),
    {
      key: "expected",
      header: "Expected answer",
      className: "max-w-[20rem] truncate",
      sortValue: (item) => item.expected,
      cell: (item) => <span className="text-xs text-ink-2">{item.expected || "—"}</span>,
    },
  ];
}

function Cases({ item, canEdit }: { item: Eval; canEdit: boolean }) {
  const cases = useEvalCases(item.id);
  const remove = useDeleteCases(item.id);
  const variables = variablesOf(item.prompt);
  const shown = variables.join();
  const columns = useMemo(() => caseColumns(shown ? shown.split(",") : []), [shown]);
  const list = useLocalTable(cases.data, columns, "eval-cases");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<{ caseId: string | null } | "import" | "delete" | null>(null);
  const close = () => setOpen(null);
  const ticks: Ticks<EvalCase> = canEdit ? { selectedKeys: selected, onSelectionChange: setSelected } : {};
  const many = selected.size === 1 ? "case" : "cases";
  return (
    <section className="mb-6">
      <SectionHeader
        title="Cases"
        meta={cases.data ? count(cases.data.length) : undefined}
        actions={
          canEdit && (
            <>
              <Button size="sm" variant="secondary" onClick={() => setOpen("import")}>
                <ArrowUpFromLine /> Import CSV
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setOpen({ caseId: null })}>
                <Plus /> Add case
              </Button>
            </>
          )
        }
      />
      <Panel footer={<TablePager label="Cases pages" pager={list.pager} total={list.total} />}>
        <DataTable
          aria-label="Cases"
          {...list.table}
          loading={cases.isPending}
          rowLabel={caseLabel}
          onRowAction={(row) => setOpen({ caseId: row.id })}
          {...ticks}
          empty={<Empty title="No cases yet">Add the inputs this prompt has to get right: the usual ones, and the ones it got wrong before.</Empty>}
        />
      </Panel>
      <SelectionBar
        count={selected.size}
        noun="case"
        onClear={() => setSelected(new Set())}
        actions={[{ label: "Delete", icon: <TrashBin />, destructive: true, onClick: () => setOpen("delete") }]}
      />
      {open === "import" && <ImportDialog item={item} onClose={close} />}
      {open !== null && typeof open === "object" && <CaseDialog item={item} caseId={open.caseId} canEdit={canEdit} onClose={close} />}
      <ConfirmDialog
        size="sm"
        open={open === "delete"}
        onOpenChange={(next) => !next && close()}
        title={`Delete ${selected.size} ${many}?`}
        description="Runs keep the cases they started with."
        confirmLabel={`Delete ${many}`}
        tone="danger"
        onConfirm={() => remove.mutateAsync([...selected]).then(() => setSelected(new Set()))}
      />
    </section>
  );
}

const RUN_COLUMNS: DataTableColumn<EvalRunSummary>[] = [
  {
    key: "candidates",
    header: "Candidates",
    pinned: true,
    rowHeader: true,
    className: "max-w-[14rem] sm:max-w-[30rem]",
    cell: (run) => (
      <div className="min-w-0">
        {run.candidates.slice(0, 2).map((one) => (
          <div key={one.id} className="truncate">
            <span className="font-medium">{versionLabel(one)}</span> <span className="mono text-xs text-ink-2">{modelLabel(one)}</span>
            <span className="text-xs text-muted">
              {" "}
              {one.graded ? `${count(one.passed)} of ${count(one.graded)} passed` : "none graded"}
            </span>
          </div>
        ))}
        {run.candidates.length > 2 && <div className="text-2xs text-faint">and {run.candidates.length - 2} more</div>}
      </div>
    ),
  },
  { key: "status", header: "Status", className: "w-0 whitespace-nowrap", cell: (run) => <RunStatusChip status={run.status} /> },
  {
    key: "cost",
    header: "Cost",
    numeric: true,
    cell: (run) => (run.usage.cost_usd === null ? <span className="text-muted">unpriced</span> : usd(run.usage.cost_usd, { precise: true })),
  },
  {
    key: "started",
    header: "Started",
    numeric: true,
    className: "whitespace-nowrap",
    cell: (run) => <span className="text-muted">{ago(run.created_at)}</span>,
  },
];

function Runs({ evalId }: { evalId: string }) {
  const pager = usePager("eval-runs", evalId);
  const widths = useColumnWidths("eval-runs");
  const runs = useEvalRuns(evalId, { limit: pager.pageSize, offset: pager.offset });
  const navigate = useNavigate();
  return (
    <section>
      <SectionHeader title="Runs" />
      <Panel footer={<TablePager label="Runs pages" pager={pager} total={runs.data?.total} />}>
        <DataTable
          {...widths}
          aria-label="Runs"
          columns={RUN_COLUMNS}
          rows={runs.data?.items}
          loading={runs.isPending}
          rowLabel={(run) => run.candidates.map(versionLabel).join(", ")}
          onRowAction={(run) => navigate(`/evals/${evalId}/runs/${run.id}`)}
          empty={<Empty title="No runs yet">Run the eval to see which cases each version and model gets right.</Empty>}
        />
      </Panel>
    </section>
  );
}
