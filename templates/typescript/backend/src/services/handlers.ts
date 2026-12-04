// Job handlers: a kind → how to check its payload, and what the worker runs.
//
// A handler runs outside any transaction and may take minutes. Throw to fail the job: the
// message is stored on the job row, so keep it free of secrets (ApiError messages are).
// `check` runs when the job is submitted over the API, so a bad payload is refused with 422
// instead of failing later in the worker.
import { runInput } from "../contracts";
import { unprocessable } from "../errors";
import { run, type RunDeps } from "./runs";

export type JobContext = {
  jobId: string;
  /** Who queued it: "dashboard", "api", or null for jobs the app queued itself. */
  userId: string | null;
  /** Aborted once the job is cancelled or its lease is lost: stop early, the result is dropped. */
  signal: AbortSignal;
};

export type Handler = {
  check(payload: Record<string, unknown>): void;
  run(deps: RunDeps, payload: Record<string, unknown>, context: JobContext): Promise<Record<string, unknown>>;
};

const llmRun: Handler = {
  check(payload) {
    const parsed = runInput.safeParse(payload);
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join(".") || "payload"))];
      throw unprocessable(`Invalid llm.run payload: ${fields.join(", ")}.`);
    }
  },
  /** Payload = a run request: {prompt_key, variables, provider_id, model, …}. */
  run: (deps, payload, context) => run(deps, runInput.parse(payload), {
    source: "job",
    userId: context.userId,
    jobId: context.jobId,
    // Cancelled, or the lease is gone: no new provider request or retry starts.
    signal: context.signal,
  }),
};

export const HANDLERS: Record<string, Handler> = {
  "llm.run": llmRun,
};
