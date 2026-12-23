import { Breadcrumb } from "@/components/pui/breadcrumb/breadcrumb";
import { Button, ButtonLink } from "@/components/pui/button/button";
import { ConfirmDialog } from "@/components/pui/dialog/dialog";
import { Drawer, DrawerContent, useDrawerItem } from "@/components/pui/drawer/drawer";
import { DataTable, type DataTableColumn } from "@/components/pui/sortable-data-table/sortable-data-table";
import { useMemo, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router";
import { useCan } from "../../app/session";
import { ago, count, dateTime, ms, tokens, usd } from "../../lib/format";
import { useHealth } from "../../lib/hooks";
import { Card, CodeBlock, CopyButton, Dot, Empty, Morph, PageHeader, PageSkeleton, Panel, SectionHeader, TablePager, useLocalTable } from "../../ui";
import { ArrowRotateRight, Sparkles, TrashBin, TriangleExclamation, Xmark } from "../../ui/icons";
import { FlowDiagram, type NodeState } from "./FlowDiagram";
import { isGone, isMoving, useCancelFlowRun, useDeleteFlowRun, useFlowRun, useResumeFlowRun } from "./hooks";
import { RunStatusChip } from "./RunStatusChip";
import type { FlowCall, FlowCheckpoint, FlowRunDetail, FlowRunStatus } from "./types";

const json = (value: unknown) => JSON.stringify(value, null, 2);

/** How long after the run started `iso` came: "+1.2s". */
const since = (run: FlowRunDetail, iso: string) => `+${ms(Math.max(0, Date.parse(iso) - Date.parse(run.created_at)))}`;

export function FlowRunPage() {
  const { name = "", runId = "" } = useParams();
  return <RunView key={runId} name={name} runId={runId} />;
}

function RunView({ name, runId }: { name: string; runId: string }) {
  const run = useFlowRun(runId);
  const cancel = useCancelFlowRun(runId);
  const remove = useDeleteFlowRun(runId);
  // Cancelling, resuming and deleting need flows.run.
  const canRun = useCan("flows.run");
  const worker = useHealth().data?.worker;
  const navigate = useNavigate();
  const [deleting, setDeleting] = useState(false);
  const back = `/flows/${encodeURIComponent(name)}`;

  if (run.isPending) return <PageSkeleton />;
  if (!run.data || isGone(run.error)) {
    return (
      <Empty
        title="Run not found"
        action={
          <ButtonLink size="sm" href={back} variant="secondary">
            Back to the flow
          </ButtonLink>
        }
      >
        It may have been deleted.
      </Empty>
    );
  }
  const r = run.data;

  return (
    <>
      <Breadcrumb
        className="mb-3"
        items={[
          { label: "Flows", href: "/flows" },
          { label: r.title ?? r.flow, href: back },
          { label: "Run" },
        ]}
      />
      <PageHeader
        title="Run"
        eyebrow={
          <span className="inline-flex items-center gap-2">
            <RunStatusChip status={r.status} /> Started {dateTime(r.created_at)}
          </span>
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
      <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="min-w-0 space-y-3">
          {r.resumable && canRun && <ResumeCard run={r} />}
          {r.status === "queued" && worker && !worker.online && (
            <p className="text-xs text-muted">
              The worker is offline: start it with <span className="mono">uv run tasks.py worker</span>.
            </p>
          )}
          {r.error && <CodeBlock title="Error" icon={<TriangleExclamation />} tone="danger" text={r.error} />}
          <CodeBlock title="Input" text={json(r.input)} />
          <Checkpoints run={r} />
          {r.output && <CodeBlock title="Output" icon={<Sparkles />} tone="ok" text={json(r.output)} />}
          <Calls run={r} />
        </div>
        <div className="min-w-0 space-y-3">
          <UsagePanel run={r} />
          <DetailsPanel run={r} />
        </div>
      </div>
      <ConfirmDialog
        size="sm"
        open={deleting}
        onOpenChange={setDeleting}
        title="Delete this run?"
        description="Its checkpoints go with it, and a run still going is cancelled first. Its calls stay in Usage."
        confirmLabel="Delete run"
        tone="danger"
        onConfirm={() => remove.mutateAsync().then(() => navigate(back))}
      />
    </>
  );
}

function ResumeCard({ run }: { run: FlowRunDetail }) {
  const resume = useResumeFlowRun(run.id);
  const how = run.status === "failed" ? "A step failed" : `Its job was ${run.job_status ?? "stopped"}`;
  return (
    <Card className="flex flex-wrap items-start gap-3 p-4">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="text-sm font-medium">The run stopped part-way</div>
        <p className="text-xs text-muted">
          {how} before it finished. Resume runs it again: the steps that finished give what they returned, without asking the
          model again, and the rest run. A step that was in flight when it stopped runs again, and its model calls may be billed
          again.
        </p>
      </div>
      <Button size="sm" loading={resume.isPending} onClick={() => resume.mutate()}>
        <ArrowRotateRight /> Resume
      </Button>
    </Card>
  );
}

const WAITING: NodeState = { label: "Waiting", tone: "neutral", faint: true };
const DONE: NodeState = { label: "Done", tone: "ok" };

/** How the nodes a run is at stand, by the run's status. */
const CURRENT: Record<Exclude<FlowRunStatus, "queued">, NodeState> = {
  running: { label: "Running", tone: "info", pulse: true },
  completed: DONE,
  failed: { label: "Failed", tone: "danger" },
  cancelled: { label: "Stopped", tone: "neutral" },
  interrupted: { label: "Stopped", tone: "warn" },
};

/** How a node stands in the run. In a loop it can finish more than once. A run queued to
 *  resume still names the nodes it stopped at, and is at none. */
function nodeState(run: FlowRunDetail, node: string): NodeState {
  const finished = run.checkpoints.filter((checkpoint) => checkpoint.node === node).length;
  if (run.status !== "queued" && run.current_nodes.includes(node)) return CURRENT[run.status] ?? WAITING;
  if (finished) return finished > 1 ? { ...DONE, label: `Done ${finished} times` } : DONE;
  if (isMoving(run.status)) return WAITING;
  return { ...WAITING, label: run.status === "completed" ? "Not run" : "Not finished" };
}

/** The run's steps, drawn and then listed in the order they finished: a finished node, or its
 *  row, opens what the step returned. */
function Checkpoints({ run }: { run: FlowRunDetail }) {
  const [open, setOpen] = useState<string | null>(null);
  const columns = useMemo(() => checkpointColumns(run), [run]);
  const list = useLocalTable(run.checkpoints, columns, "flow-checkpoints");
  // The last step opened stays on screen while the drawer slides out.
  const last = useDrawerItem(open);
  const shown = run.checkpoints.find((checkpoint) => checkpoint.id === last);
  // A node that finished more than once opens its last time.
  const opener = (node: string) => {
    const latest = run.checkpoints.findLast((checkpoint) => checkpoint.node === node);
    return latest && (() => setOpen(latest.id));
  };
  return (
    <section>
      <SectionHeader title="Steps" meta={`${count(run.checkpoints.length)} finished`} />
      {run.graph && (
        <Panel className="mb-3">
          <FlowDiagram graph={run.graph} label="Steps of this run" stateOf={(node) => nodeState(run, node)} onOpen={opener} />
        </Panel>
      )}
      <Panel footer={<TablePager label="Steps pages" pager={list.pager} total={list.total} />}>
        <DataTable
          aria-label="Steps"
          {...list.table}
          rowLabel={(checkpoint) => checkpoint.node}
          onRowAction={(checkpoint) => setOpen(checkpoint.id)}
          empty={<Empty title="No steps yet">Each step of the flow lists here once it finishes.</Empty>}
        />
      </Panel>
      <Drawer open={open !== null} onOpenChange={(next) => !next && setOpen(null)}>
        <DrawerContent title={shown?.node ?? "Step"} description={shown ? dateTime(shown.created_at) : undefined} width="40rem">
          {shown && <CheckpointDetail run={run} checkpoint={shown} />}
        </DrawerContent>
      </Drawer>
    </section>
  );
}

/** Which pass of the run a checkpoint is in: 0 for the first, 1 after the first resume. */
const passOf = (run: FlowRunDetail, checkpoint: FlowCheckpoint) => [...new Set(run.checkpoints.map((c) => c.invoke_id))].indexOf(checkpoint.invoke_id);

/** "after summarize", or how its pass started: the run, or a resume. */
function cameAfter(run: FlowRunDetail, checkpoint: FlowCheckpoint) {
  if (checkpoint.prev_node !== "__start__") return `after ${checkpoint.prev_node}`;
  const pass = passOf(run, checkpoint);
  return pass ? `first after resume ${pass}` : "first";
}

function checkpointColumns(run: FlowRunDetail): DataTableColumn<FlowCheckpoint>[] {
  return [
    {
      key: "node",
      header: "Step",
      pinned: true,
      className: "max-w-[16rem]",
      cell: (checkpoint) => (
        <div className="min-w-0">
          <div className="mono truncate text-xs">{checkpoint.node}</div>
          <div className="truncate text-2xs text-faint">{cameAfter(run, checkpoint)}</div>
        </div>
      ),
    },
    {
      key: "fields",
      header: "Updated",
      className: "max-w-[16rem] truncate",
      cell: (checkpoint) => <span className="mono text-xs text-ink-2">{checkpoint.updated_fields.join(", ") || "—"}</span>,
    },
    { key: "try", header: "Try", numeric: true, cell: (checkpoint) => checkpoint.attempt ?? "—" },
    { key: "at", header: "At", numeric: true, className: "whitespace-nowrap", cell: (checkpoint) => <span className="text-muted">{since(run, checkpoint.created_at)}</span> },
  ];
}

function CheckpointDetail({ run, checkpoint }: { run: FlowRunDetail; checkpoint: FlowCheckpoint }) {
  return (
    <div className="space-y-6">
      <div className="divide-y divide-line">
        <Row label="After">{cameAfter(run, checkpoint)}</Row>
        <Row label="Step">{checkpoint.step}</Row>
        <Row label="Try">{checkpoint.attempt ?? "—"}</Row>
        <Row label="At">{since(run, checkpoint.created_at)}</Row>
        <Row label="Pass">
          <span className="inline-flex items-center gap-1">
            <span className="mono text-xs">{checkpoint.invoke_id}</span>
            <CopyButton text={checkpoint.invoke_id} label="Copy pass id" />
          </span>
        </Row>
        {checkpoint.dispatch_id && (
          <Row label="Dispatch">
            <span className="mono text-xs">{checkpoint.dispatch_id}</span>
          </Row>
        )}
      </div>
      {checkpoint.updates ? (
        <CodeBlock title="Returned" text={json(checkpoint.updates)} />
      ) : (
        <p className="text-xs text-muted">A fan-out's checkpoint keeps no updates: each branch it sent shows as a step of its own.</p>
      )}
    </div>
  );
}

function callColumns(run: FlowRunDetail): DataTableColumn<FlowCall>[] {
  return [
    {
      key: "prompt",
      header: "Prompt",
      pinned: true,
      className: "max-w-[18rem]",
      cell: (call) => (
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Dot tone={call.status === "ok" ? "ok" : "danger"} />
            <span className="truncate font-medium">{call.prompt_key}</span>
          </div>
          {call.error && (
            <div className="truncate text-xs text-danger" title={call.error}>
              {call.error}
            </div>
          )}
        </div>
      ),
    },
    { key: "tokens", header: "Tokens", numeric: true, cell: (call) => tokens(call.input_tokens + call.output_tokens) },
    {
      key: "cost",
      header: "Cost",
      numeric: true,
      cell: (call) => (call.cost_usd === null ? <span className="text-muted">unpriced</span> : usd(call.cost_usd, { precise: true })),
    },
    { key: "latency", header: "Latency", numeric: true, cell: (call) => <span className="text-ink-2">{ms(call.latency_ms)}</span> },
    { key: "at", header: "At", numeric: true, className: "whitespace-nowrap", cell: (call) => <span className="text-muted">{since(run, call.created_at)}</span> },
  ];
}

/** The run's model requests, a row each, in Usage too. */
function Calls({ run }: { run: FlowRunDetail }) {
  const columns = useMemo(() => callColumns(run), [run]);
  const list = useLocalTable(run.calls, columns, "flow-calls");
  return (
    <section>
      <SectionHeader title="Model calls" meta={count(run.calls.length)} />
      <Panel footer={<TablePager label="Model calls pages" pager={list.pager} total={list.total} />}>
        <DataTable
          aria-label="Model calls"
          {...list.table}
          rowLabel={(call) => call.prompt_key}
          empty={<Empty title="No calls yet">Each request a step makes to the model lists here, with its tokens and cost.</Empty>}
        />
      </Panel>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5 text-sm">
      <span className="text-muted">{label}</span>
      <span className="min-w-0 truncate text-right">{children}</span>
    </div>
  );
}

function UsagePanel({ run }: { run: FlowRunDetail }) {
  const { usage } = run;
  return (
    <Panel title="Usage" bodyClassName="divide-y divide-line px-4 py-1.5 tabular-nums">
      <Row label="Model calls">
        <Morph>{count(usage.calls)}</Morph>
      </Row>
      <Row label="Input tokens">
        <Morph>{tokens(usage.input_tokens)}</Morph>
      </Row>
      <Row label="Output tokens">
        <Morph>{tokens(usage.output_tokens)}</Morph>
      </Row>
      <Row label="Cost">
        <Morph>{usage.cost_usd === null ? "unpriced" : usd(usage.cost_usd, { precise: true })}</Morph>
      </Row>
    </Panel>
  );
}

function DetailsPanel({ run }: { run: FlowRunDetail }) {
  return (
    <Panel title="Details" bodyClassName="divide-y divide-line px-4 py-1.5">
      <Row label="Model">
        <span className="mono text-xs">{run.provider ? `${run.provider} · ${run.model}` : run.model}</span>
      </Row>
      <Row label="Job">{run.job_status ?? "—"}</Row>
      <Row label="Finished">{run.finished_at ? ago(run.finished_at) : "—"}</Row>
    </Panel>
  );
}
