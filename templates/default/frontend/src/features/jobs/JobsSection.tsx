import { ArrowRotateLeft, Xmark } from "@gravity-ui/icons";
import { Button } from "pui/button";
import { ago, count } from "../../lib/format";
import { useCancelJob, useJobs, useRequeueJob } from "../../lib/hooks";
import type { Job } from "../../lib/types";
import { Chip, Meter, Morph, Panel, SectionHeader, type Tone } from "../../ui";

const TONE: Record<Job["status"], Tone> = {
  queued: "neutral",
  running: "info",
  succeeded: "ok",
  failed: "danger",
  interrupted: "warn",
  cancelled: "neutral",
};

/**
 * Recent background jobs (`useJobs`, polled faster while one is queued or running), each
 * with the progress its handler last reported. Nothing shows until the project queues one.
 */
export function JobsSection() {
  const { data } = useJobs();
  if (!data?.jobs.length) return null;
  const { queued, running } = data.worker;
  return (
    <section className="mt-6">
      <SectionHeader title="Background jobs" meta={`${count(queued)} queued · ${count(running)} running`} />
      <Panel>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Job</th>
                <th className="w-[40%]">Progress</th>
                <th className="num">Attempts</th>
                <th className="num">Queued</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.jobs.map((job) => (
                <JobRow key={job.id} job={job} />
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </section>
  );
}

function JobRow({ job }: { job: Job }) {
  const cancel = useCancelJob();
  const requeue = useRequeueJob();
  const active = job.status === "queued" || job.status === "running";
  return (
    <tr>
      <td className="max-w-[18rem]">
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
      </td>
      <td>
        <Progress job={job} />
      </td>
      <td className="num text-ink-2">{count(job.attempts)}</td>
      <td className="num whitespace-nowrap text-muted">{ago(job.created_at)}</td>
      <td className="w-0 whitespace-nowrap text-right">
        {active ? (
          <Button size="xs" variant="ghost" loading={cancel.isPending} onClick={() => cancel.mutate(job.id)}>
            <Xmark /> Cancel
          </Button>
        ) : job.stopping ? (
          // Cancelled, and its run hasn't returned yet: it can run again once it has.
          <Button size="xs" variant="ghost" disabled>
            <ArrowRotateLeft /> Stopping…
          </Button>
        ) : job.status !== "succeeded" ? (
          <Button size="xs" variant="ghost" loading={requeue.isPending} onClick={() => requeue.mutate(job.id)}>
            <ArrowRotateLeft /> Run again
          </Button>
        ) : null}
      </td>
    </tr>
  );
}

/** `done / total · message`, with a meter when the total is known. */
function Progress({ job }: { job: Job }) {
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
