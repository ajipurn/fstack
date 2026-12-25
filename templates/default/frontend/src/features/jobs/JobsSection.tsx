import { ArrowRotateLeft, Xmark } from "../../ui/icons";
import { Button } from "@/components/pui/button/button";
import { DataTable, type DataTableColumn } from "@/components/pui/sortable-data-table/sortable-data-table";
import { useCan } from "../../app/session";
import { ago, count } from "../../lib/format";
import { useCancelJob, useJobs, useRequeueJob } from "../../lib/hooks";
import type { ListedJob } from "../../lib/types";
import { Chip, Meter, Morph, Panel, SectionHeader, TablePager, useColumnWidths, usePager, type Tone } from "../../ui";

const TONE: Record<ListedJob["status"], Tone> = {
  queued: "neutral",
  running: "info",
  succeeded: "ok",
  failed: "danger",
  interrupted: "warn",
  cancelled: "neutral",
};

const COLUMNS: DataTableColumn<ListedJob>[] = [
  {
    key: "job",
    header: "Job",
    pinned: true,
    className: "max-w-[18rem]",
    cell: (job) => (
      <>
        <div className="flex items-center gap-2">
          <span className="mono truncate text-xs text-ink-2">{job.kind}</span>
          <Chip tone={TONE[job.status]}>{job.status}</Chip>
          {job.priority !== 0 && <Chip outline>priority {job.priority}</Chip>}
        </div>
        {job.error && job.status !== "cancelled" && (
          <div className="mt-1 truncate text-xs text-danger" title={job.error}>
            {job.error}
          </div>
        )}
      </>
    ),
  },
  { key: "progress", header: "Progress", className: "w-[40%]", cell: (job) => <Progress job={job} /> },
  { key: "attempts", header: "Attempts", numeric: true, cell: (job) => <span className="text-ink-2">{count(job.attempts)}</span> },
  { key: "queued", header: "Queued", numeric: true, cell: (job) => <span className="whitespace-nowrap text-muted">{ago(job.created_at)}</span> },
  { key: "actions", header: <span className="sr-only">Actions</span>, className: "w-0 whitespace-nowrap text-right", cell: (job) => <JobActions job={job} /> },
];

/**
 * Background jobs, newest first a page at a time (`useJobs`, polled faster while one is
 * queued or running), each with the progress its handler last reported. Nothing shows until
 * the project queues one.
 */
export function JobsSection() {
  const pager = usePager("jobs");
  const widths = useColumnWidths("jobs");
  const { data } = useJobs({ limit: pager.pageSize, offset: pager.offset });
  if (!data?.total) return null;
  const { queued, running } = data.worker;
  return (
    <section className="mt-6">
      <SectionHeader title="Background jobs" meta={`${count(queued)} queued · ${count(running)} running`} />
      <Panel footer={<TablePager label="Jobs pages" pager={pager} total={data.total} />}>
        <DataTable {...widths} aria-label="Background jobs" columns={COLUMNS} rows={data.jobs} rowLabel={(job) => job.kind} />
      </Panel>
    </section>
  );
}

/** Cancel a job that is queued or running, or run a finished one that didn't succeed again. */
function JobActions({ job }: { job: ListedJob }) {
  const cancel = useCancelJob();
  const requeue = useRequeueJob();
  const canManage = useCan("jobs.manage");
  const active = job.status === "queued" || job.status === "running";
  if (!canManage) return null;
  if (active) {
    return (
      <Button size="xs" variant="ghost" loading={cancel.isPending} onClick={() => cancel.mutate(job.id)}>
        <Xmark /> Cancel
      </Button>
    );
  }
  if (job.stopping) {
    // Cancelled, and its run hasn't returned yet: it can run again once it has.
    return (
      <Button size="xs" variant="ghost" disabled>
        <ArrowRotateLeft /> Stopping…
      </Button>
    );
  }
  if (job.status === "succeeded") return null;
  return (
    <Button size="xs" variant="ghost" loading={requeue.isPending} onClick={() => requeue.mutate(job.id)}>
      <ArrowRotateLeft /> Run again
    </Button>
  );
}

/** `done / total · message`, with a meter when the total is known. */
function Progress({ job }: { job: ListedJob }) {
  const progress = job.progress;
  if (!progress) return <span className="text-xs text-muted">{job.status === "running" ? "Started" : "—"}</span>;
  const steps = progress.total === null ? `${count(progress.done)} done` : `${count(progress.done)} / ${count(progress.total)}`;
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex min-w-0 items-baseline gap-2 text-xs">
        <Morph className="shrink-0 tabular-nums text-ink">{steps}</Morph>
        {progress.message && (
          <span className="truncate text-muted" title={progress.message}>
            {progress.message}
          </span>
        )}
      </div>
      {progress.total !== null && <Meter value={Math.min(progress.done, progress.total)} max={progress.total} />}
    </div>
  );
}
