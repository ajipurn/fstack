// `make worker` (`bun run worker`): the background job loop. Run it as its own process or
// service; API restarts don't stop it, and it never replays a job whose lease was lost.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { eq, sql } from "drizzle-orm";
import { readConfig, readDatabaseUrl } from "./config";
import { openDatabase, stamp, type Database } from "./db";
import { ApiError } from "./errors";
import { scrub } from "./llm/errors";
import { workerHeartbeats } from "./schema";
import { HANDLERS } from "./services/handlers";
import { claim, epoch, expireLeases, finish, heartbeat, HEARTBEAT_SECONDS } from "./services/jobs";
import type { RunDeps } from "./services/runs";

export type WorkerOptions = {
  /** How often a running job renews its lease and the worker reports in (default 10 s). */
  heartbeatMs?: number;
  /** How long a slot waits when the queue is empty (default 1 s). */
  idleMs?: number;
};

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  if (signal?.aborted) return resolve();
  const timer = setTimeout(done, ms);
  function done() {
    clearTimeout(timer);
    signal?.removeEventListener("abort", done);
    resolve();
  }
  signal?.addEventListener("abort", done, { once: true });
});

/** Claim one queued job and run it to the end. False when the queue was empty. */
export async function processOne(deps: RunDeps, options: WorkerOptions = {}) {
  const claimed = await deps.db.transaction(async (tx) => {
    await expireLeases(tx);
    return claim(tx);
  });
  if (!claimed) return false;
  const { job, token } = claimed;
  const lost = new AbortController();
  const beating = new AbortController();
  // Renew the lease while the handler runs. A failed renewal means the job was cancelled or
  // the lease expired: abort so the run starts no new request, and drop its result.
  const beat = (async () => {
    while (!beating.signal.aborted) {
      await sleep(options.heartbeatMs ?? HEARTBEAT_SECONDS * 1000, beating.signal);
      if (beating.signal.aborted) return;
      try {
        if (!(await heartbeat(deps.db, job.id, token))) return lost.abort();
      } catch {
        console.warn(`heartbeat failed for job ${job.id}; retrying`);
      }
    }
  })();

  let result: Record<string, unknown> | null = null;
  let error: string | null = null;
  try {
    const handler = HANDLERS[job.kind];
    if (!handler) throw new ApiError(422, `Unknown job kind '${job.kind}'.`);
    result = await handler.run(deps, job.payload, { jobId: job.id, userId: job.created_by, signal: lost.signal });
  } catch (failure) {
    if (failure instanceof ApiError) error = failure.message;
    else {
      const { name, message } = failure instanceof Error ? failure : new Error(String(failure));
      console.error(`job ${job.id} failed:`, name);
      error = scrub(`${name}: ${message}`);
    }
  } finally {
    beating.abort();
    await beat;
  }
  if (lost.signal.aborted) {
    console.warn(`job ${job.id} lost its lease; result dropped`);
    return true;
  }
  await finish(deps.db, job.id, token, { result, error });
  console.log(`job ${job.id} ${error ? "failed" : "succeeded"}`);
  return true;
}

/** Run `concurrency` job slots and report in until `stop` aborts; running jobs finish first. */
export async function serve(deps: RunDeps, stop: AbortSignal, concurrency: number, options: WorkerOptions = {}) {
  const workerId = randomUUID();
  const host = hostname().slice(0, 255);
  const started = stamp();
  const presence = (async () => {
    while (!stop.aborted) {
      try {
        await deps.db.insert(workerHeartbeats).values({ id: workerId, host, last_seen: epoch(), started_at: started })
          .onDuplicateKeyUpdate({ set: { last_seen: epoch() } });
      } catch {
        console.warn("presence update failed; retrying");
      }
      await sleep(options.heartbeatMs ?? HEARTBEAT_SECONDS * 1000, stop);
    }
  })();
  const slot = async () => {
    while (!stop.aborted) {
      let worked = false;
      try {
        worked = await processOne(deps, options);
      } catch (failure) {
        console.error("worker iteration failed; lease expiry will recover:", (failure as Error).name);
      }
      if (!worked) await sleep(options.idleMs ?? 1000, stop);
    }
  };
  console.log(`worker ${workerId.slice(0, 8)} up · ${concurrency} slot(s)`);
  await Promise.all([presence, ...Array.from({ length: concurrency }, slot)]);
  await deps.db.delete(workerHeartbeats).where(eq(workerHeartbeats.id, workerId));
  console.log(`worker ${workerId.slice(0, 8)} stopped`);
}

/** Refuse to start on a database whose migrations are missing or pending. */
export async function checkSchema(db: Database) {
  const journal = JSON.parse(readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8")) as {
    entries: unknown[];
  };
  let applied = 0;
  try {
    const [rows] = await db.execute(sql`select count(*) as n from fstack_ts_migrations`);
    applied = Number((rows as unknown as { n: number }[])[0]?.n ?? 0);
  } catch {
    applied = 0; // no migrations table yet
  }
  if (applied < journal.entries.length) {
    throw new Error("Database migrations are pending. Run `make migrate` (or `bun run db:migrate`).");
  }
}

if (import.meta.main) {
  const config = readConfig();
  const database = openDatabase(readDatabaseUrl());
  try {
    await checkSchema(database.db);
  } catch (failure) {
    console.error((failure as Error).message);
    await database.close();
    process.exit(1);
  }
  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      if (stop.signal.aborted) {
        console.warn("stopping now; running jobs become interrupted when their lease runs out");
        process.exit(130);
      }
      console.log("stopping: running jobs finish first (press Ctrl-C again to quit now)");
      stop.abort();
    });
  }
  await serve({ db: database.db, config, send: fetch }, stop.signal, config.workerConcurrency);
  await database.close();
}
