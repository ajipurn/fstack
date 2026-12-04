// Background jobs on MySQL. A job is leased by one worker and fenced by its lease token; a
// lost lease marks it `interrupted`, never silently replayed, because the provider may
// already have billed the request.
import { randomUUID } from "node:crypto";
import { and, count, desc, eq, gt, inArray, lte, sql } from "drizzle-orm";
import type { Job, WorkerStatus } from "../contracts";
import { stamp, type Executor } from "../db";
import { conflict, notFound, unprocessable } from "../errors";
import { jobs, workerHeartbeats } from "../schema";
import { HANDLERS } from "./handlers";

export const LEASE_SECONDS = 90;
export const HEARTBEAT_SECONDS = 10;
export const STALE_WORKER_SECONDS = 45;
export const INTERRUPTED = "The worker stopped while this job was running. The provider may have processed " +
  "the request; start it again if you want to retry.";

/** Lease and heartbeat times are epoch seconds. */
export const epoch = () => Date.now() / 1000;

type JobRow = typeof jobs.$inferSelect;
export type Claimed = { job: JobRow; token: string };

export function publicJob(row: JobRow): Job {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    payload: row.payload,
    result: (row.result ?? null) as Record<string, unknown> | null,
    error: row.error,
    attempts: row.attempts,
    created_by: row.created_by,
    created_at: row.created_at,
    started_at: row.started_at,
    finished_at: row.finished_at,
  };
}

/** A job submitted over the API: its payload is checked before it is queued. */
export async function submit(db: Executor, actor: string | null, kind: string, payload: Record<string, unknown>) {
  const handler = HANDLERS[kind];
  if (!handler) throw unprocessable(`Unknown job kind '${kind}'.`);
  handler.check(payload);
  return enqueue(db, kind, payload, actor);
}

/** Queue a job from application code (no payload check beyond the kind). */
export async function enqueue(db: Executor, kind: string, payload: Record<string, unknown>, userId: string | null = null) {
  if (!HANDLERS[kind]) throw unprocessable(`Unknown job kind '${kind}'.`);
  const id = randomUUID();
  await db.insert(jobs).values({ id, kind, payload, status: "queued", attempts: 0, created_by: userId, created_at: stamp() });
  return getJob(db, id);
}

async function row(db: Executor, jobId: string) {
  const [found] = await db.select().from(jobs).where(eq(jobs.id, jobId)).limit(1);
  if (!found) throw notFound("Job not found.");
  return found;
}

export async function getJob(db: Executor, jobId: string) {
  return publicJob(await row(db, jobId));
}

export async function recentJobs(db: Executor, limit = 30) {
  const rows = await db.select().from(jobs).orderBy(desc(jobs.created_at), desc(jobs.id)).limit(limit);
  return rows.map(publicJob);
}

/**
 * Queued: it never runs. Running: dropping the lease makes the worker's next heartbeat
 * fail, so the run starts no new request or retry and its result is discarded (a request
 * already sent finishes, since it may be billed).
 */
export async function cancelJob(db: Executor, jobId: string) {
  const [result] = await db.update(jobs)
    .set({ status: "cancelled", error: "Cancelled.", finished_at: stamp(), lease_token: null, lease_until: null })
    .where(and(eq(jobs.id, jobId), inArray(jobs.status, ["queued", "running"])));
  if (!result.affectedRows) {
    await row(db, jobId);
    throw conflict("Only queued or running jobs can be cancelled.");
  }
  return getJob(db, jobId);
}

/** Run a job that ended without success again, as a new job with the same payload. */
export async function retryJob(db: Executor, actor: string | null, jobId: string) {
  const job = await row(db, jobId);
  if (!["failed", "interrupted", "cancelled"].includes(job.status)) {
    throw conflict("Only failed, interrupted or cancelled jobs can be retried.");
  }
  return submit(db, actor, job.kind, job.payload);
}

/** Running jobs whose lease ran out become `interrupted`. Returns how many. */
export async function expireLeases(db: Executor) {
  const [result] = await db.update(jobs)
    .set({ status: "interrupted", error: INTERRUPTED, finished_at: stamp(), lease_token: null, lease_until: null })
    .where(and(eq(jobs.status, "running"), lte(jobs.lease_until, epoch())));
  return result.affectedRows;
}

/** Take the oldest queued job. Call it inside a transaction: the row lock keeps workers apart. */
export async function claim(db: Executor): Promise<Claimed | null> {
  const [queued] = await db.select().from(jobs).where(eq(jobs.status, "queued"))
    .orderBy(jobs.created_at, jobs.id).limit(1).for("update", { skipLocked: true });
  if (!queued) return null;
  const token = randomUUID();
  const started = stamp();
  const leaseUntil = epoch() + LEASE_SECONDS;
  const [result] = await db.update(jobs)
    .set({ status: "running", lease_token: token, lease_until: leaseUntil, attempts: sql`${jobs.attempts} + 1`, started_at: started })
    .where(and(eq(jobs.id, queued.id), eq(jobs.status, "queued")));
  if (!result.affectedRows) return null;
  return {
    job: { ...queued, status: "running", lease_token: token, lease_until: leaseUntil, attempts: queued.attempts + 1, started_at: started },
    token,
  };
}

/** Renew the lease. False once the job was cancelled or the lease expired: stop working on it. */
export async function heartbeat(db: Executor, jobId: string, token: string) {
  const now = epoch();
  const [result] = await db.update(jobs).set({ lease_until: now + LEASE_SECONDS })
    .where(and(eq(jobs.id, jobId), eq(jobs.status, "running"), eq(jobs.lease_token, token), gt(jobs.lease_until, now)));
  return result.affectedRows > 0;
}

/** Record the outcome. Fenced: only the lease holder can, so a lost job keeps its status. */
export async function finish(
  db: Executor,
  jobId: string,
  token: string,
  outcome: { result?: Record<string, unknown> | null; error?: string | null },
) {
  const error = outcome.error ? outcome.error.slice(0, 1000) : null;
  const [result] = await db.update(jobs)
    .set({
      status: error ? "failed" : "succeeded",
      result: outcome.result ?? null,
      error,
      finished_at: stamp(),
      lease_token: null,
      lease_until: null,
    })
    .where(and(eq(jobs.id, jobId), eq(jobs.status, "running"), eq(jobs.lease_token, token)));
  return result.affectedRows > 0;
}

export async function workerStatus(db: Executor): Promise<WorkerStatus> {
  const [[live], byStatus] = await Promise.all([
    db.select({ n: count() }).from(workerHeartbeats).where(gt(workerHeartbeats.last_seen, epoch() - STALE_WORKER_SECONDS)),
    db.select({ status: jobs.status, n: count() }).from(jobs)
      .where(inArray(jobs.status, ["queued", "running"])).groupBy(jobs.status),
  ]);
  const of = (status: string) => byStatus.find((entry) => entry.status === status)?.n ?? 0;
  return { online: live.n > 0, workers: live.n, queued: of("queued"), running: of("running") };
}
