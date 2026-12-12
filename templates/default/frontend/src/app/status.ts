import type { Health } from "../lib/types";

/** One indicator for the API and the background worker, and a line each for its tooltip. */
export type AppStatus = { tone: "ok" | "warn" | "danger" | "neutral"; lines: [api: string, worker: string] };

/** From `/api/health`: green while a worker runs, amber while jobs would wait for one, red
 *  when the API can't be reached, grey until it answers. */
export function appStatus(health: { data?: Health; isError: boolean }): AppStatus {
  if (health.isError) {
    return { tone: "danger", lines: ["API: unreachable", "Worker: unknown while the API is down"] };
  }
  const worker = health.data?.worker;
  if (!worker) {
    return { tone: "neutral", lines: ["API: connecting…", "Worker: waiting for the API…"] };
  }
  if (!worker.online) {
    return { tone: "warn", lines: ["API: online", "Worker: offline, jobs wait until uv run tasks.py worker starts"] };
  }
  const { workers, queued, running } = worker;
  return { tone: "ok", lines: ["API: online", `Worker: ${workers} online · ${queued} queued · ${running} running`] };
}
