import type { Health } from "../lib/types";
import type { Tone } from "../ui";

const ENVIRONMENT: Record<string, string> = { production: "Production", development: "Development", test: "Test" };

export type AppStatus = {
  tone: Tone;
  /** Live while a worker runs. */
  pulse: boolean;
  /** The environment's name, or what stands in for it. */
  label: string;
  /** The worker in a word or two, at the right of the sidebar's status card. */
  value: string;
  /** The tooltip: the API, then the worker. */
  lines: string[];
};

/** One status for the API and the background worker: green while a worker runs, amber while
 *  jobs would wait for one, red when the API can't be reached. */
export function appStatus(health: { data?: Health; isError: boolean }): AppStatus {
  if (health.isError) {
    return { tone: "danger", pulse: false, label: "API", value: "unreachable", lines: ["Can't reach the API."] };
  }
  const environment = health.data?.environment;
  const worker = health.data?.worker;
  if (!environment || !worker) {
    return { tone: "neutral", pulse: false, label: "Connecting…", value: "", lines: ["Connecting to the API…"] };
  }
  const label = ENVIRONMENT[environment] ?? environment;
  const api = `API: ${label}`;
  if (!worker.online) {
    return {
      tone: "warn",
      pulse: false,
      label,
      value: "worker offline",
      lines: [api, "Worker offline: jobs wait until uv run tasks.py worker starts."],
    };
  }
  return {
    tone: "ok",
    pulse: true,
    label,
    value: worker.running ? `${worker.running} running` : "worker online",
    lines: [api, `Worker: ${worker.workers} online · ${worker.queued} queued · ${worker.running} running`],
  };
}
