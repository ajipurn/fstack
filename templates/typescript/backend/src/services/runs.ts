// Running a prompt: the one entry point application code uses to call a model.
//
//   const result = await runPrompt(deps, "summarize", { text }, { provider: "OpenAI", model: "gpt-5.4-mini" });
//
// Every run names its prompt, provider (id or name) and model. Temperature and max output
// tokens are optional: left out, the provider's own default for that model applies. Anthropic
// requires max_tokens, so it gets the model's output limit from the models.dev catalog.
//
// Failures the provider never processed (rate limit, overload, connection refused) are
// retried up to `retries` times with exponential backoff; timeouts never are, since the
// request may have run. Aborting `signal` ends a run early: no new request or retry starts
// (one already sent still finishes and is recorded, since it may be billed).
//
// Config is resolved in a short read-only transaction, the provider is called outside any
// transaction, and every attempt, success or failure, lands in fstack_ts_llm_calls with
// tokens, cost, latency and the exact prompt version.
import { Data, Effect, Random, Result } from "effect";
import type { z } from "zod";
import type { Config } from "../config";
import { runInput, type RunRequest, type RunResult } from "../contracts";
import type { Database } from "../db";
import { ApiError, conflict, unprocessable } from "../errors";
import {
  ANTHROPIC_MAX_TOKENS, CallFailed, complete, defaultCatalog, noUsage, type Completion, type ModelSpec,
  type ProviderFetch, type Usage,
} from "../llm/backends";
import { correction, OUTPUTS, OutputInvalid, parse, schemaInstructions } from "../llm/outputs";
import { asText, missing, placeholders, render } from "../llm/templates";
import type { Rates } from "../schema";
import { recordCall, type CallSource } from "./calls";
import { costUsd, findRates } from "./pricing";
import { findRow, secretFor, specFor, type ProviderRow } from "./providers";
import { versionForRun, type VersionRow } from "./prompts";

export type RunDeps = { db: Database; config: Config; send: ProviderFetch };
export type RunOptions = {
  source?: CallSource;
  /** Who started it: "dashboard", "api", or your own user id. */
  userId?: string | null;
  jobId?: string | null;
  /** Aborting it stops the run before its next request or retry. */
  signal?: AbortSignal;
  /** Wait before retry n, in ms (±25% jitter so parallel runs don't retry in lockstep). */
  backoffMs?: readonly number[];
};

export const BACKOFF_MS = [1000, 2000, 4000, 8000, 16000] as const;

class RunStopped extends Data.TaggedError("RunStopped") {}
class ProviderFailed extends Data.TaggedError("ProviderFailed")<{ readonly message: string }> {}
class OutputRejected extends Data.TaggedError("OutputRejected")<{ readonly message: string }> {}
class UsageWriteFailed extends Data.TaggedError("UsageWriteFailed") {}

type Plan = {
  promptKey: string;
  output: z.ZodType | null;
  provider: ProviderRow;
  spec: ModelSpec;
  version: VersionRow;
  rates: Rates | null;
};

export async function resolve(deps: RunDeps, input: RunRequest): Promise<Plan> {
  const resolved = await deps.db.transaction(async (tx) => {
    const provider = await findRow(tx, input.provider_id);
    if (!provider.enabled) throw conflict(`Provider '${provider.name}' is disabled.`);
    const version = await versionForRun(tx, input.prompt_key, input.prompt_version_id);
    const rates = await findRates(tx, provider.catalog_id || defaultCatalog(provider.kind, provider.base_url), input.model);
    return { provider, version, rates };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
  const { provider, version, rates } = resolved;
  let maxTokens = input.max_tokens ?? null;
  if (maxTokens === null && provider.kind === "anthropic") maxTokens = rates?.output_limit || ANTHROPIC_MAX_TOKENS;
  return {
    promptKey: input.prompt_key,
    output: OUTPUTS[input.prompt_key] ?? null,
    provider,
    spec: specFor(deps.config, provider, input.model, {
      temperature: input.temperature ?? null,
      maxTokens,
      secret: await secretFor(deps.config, provider),
    }),
    version,
    rates,
  };
}

function waitForStop(signal: AbortSignal) {
  return Effect.callback<never, RunStopped>((resume) => {
    const stop = () => resume(Effect.fail(new RunStopped()));
    if (signal.aborted) {
      stop();
      return;
    }
    signal.addEventListener("abort", stop, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", stop));
  });
}

const add = (a: Usage, b: Usage): Usage => ({
  input_tokens: a.input_tokens + b.input_tokens,
  output_tokens: a.output_tokens + b.output_tokens,
  cache_read_tokens: a.cache_read_tokens + b.cache_read_tokens,
  cache_write_tokens: a.cache_write_tokens + b.cache_write_tokens,
});

export async function run(deps: RunDeps, input: RunRequest, options: RunOptions = {}): Promise<RunResult> {
  const plan = await resolve(deps, input);
  const { version } = plan;
  const required = placeholders(version.system, version.user_template);
  const absent = missing(required, input.variables);
  if (absent.length) throw unprocessable(`Missing variables: ${absent.join(", ")}.`);
  const values = Object.fromEntries(required.map((name) => [name, asText(input.variables[name])]));
  const system = render(version.system, values) + (plan.output ? schemaInstructions(plan.output) : "");
  const user = render(version.user_template, values);

  const signal = options.signal ?? new AbortController().signal;
  const backoff = options.backoffMs ?? BACKOFF_MS;
  const callIds: string[] = [];

  const record = (usage: Usage, latencyMs: number, status: "ok" | "error", error: string | null,
    request: { system: string; user: string }, response: string | null = null) =>
    Effect.tryPromise({
      try: () => recordCall(deps.db, {
        provider: { id: plan.provider.id, name: plan.provider.name, kind: plan.provider.kind },
        model: plan.spec.model,
        promptKey: plan.promptKey,
        version: { id: version.id, version: version.version, digest: version.digest },
        usage,
        costUsd: costUsd(plan.rates, usage),
        rates: plan.rates,
        latencyMs,
        status,
        error,
        source: options.source ?? "api",
        userId: options.userId ?? null,
        jobId: options.jobId ?? null,
        request,
        response,
      }, deps.config.logPayloads),
      catch: () => new UsageWriteFailed(),
    }).pipe(Effect.tap((id) => Effect.sync(() => callIds.push(id))));

  /** One answer from the provider, retrying only failures it never processed. */
  const answer = (prompt: string) => Effect.gen(function* () {
    const request = { system: prompt, user };
    for (let attempt = 0; ; attempt++) {
      if (signal.aborted) return yield* new RunStopped();
      const outcome = yield* Effect.tryPromise({
        try: () => complete(plan.spec, prompt, user, deps.send),
        catch: (error) => error instanceof CallFailed ? error : new CallFailed(String(error), noUsage(), 0, false),
      }).pipe(Effect.result);
      if (Result.isSuccess(outcome)) return { completion: outcome.success, request };
      const failure = outcome.failure;
      yield* record(failure.usage, failure.latencyMs, "error", failure.message, request);
      if (!failure.retryable || attempt >= input.retries) return yield* new ProviderFailed({ message: failure.message });
      const delay = (backoff[attempt] ?? backoff.at(-1) ?? 0) * (yield* Random.nextBetween(0.75, 1.25));
      yield* Effect.raceFirst(Effect.sleep(delay), waitForStop(signal));
    }
  });

  const program = Effect.gen(function* () {
    const rounds = plan.output ? 2 : 1;
    let total = noUsage();
    let cost: number | null = 0;
    let latency = 0;
    let feedback = "";
    for (let round = 0; round < rounds; round++) {
      const prompt = system + (feedback ? correction(feedback) : "");
      const { completion, request }: { completion: Completion; request: { system: string; user: string } } = yield* answer(prompt);
      total = add(total, completion.usage);
      latency += completion.latencyMs;
      const callCost = costUsd(plan.rates, completion.usage);
      cost = cost === null || callCost === null ? null : cost + callCost;
      let data: Record<string, unknown> | null = null;
      let error: string | null = null;
      if (plan.output) {
        try {
          data = parse(plan.output, completion.text);
        } catch (invalid) {
          if (!(invalid instanceof OutputInvalid)) throw invalid;
          feedback = invalid.feedback;
          error = ("Invalid output: " + invalid.feedback).slice(0, 1000);
        }
      }
      yield* record(completion.usage, completion.latencyMs, error ? "error" : "ok", error, request, completion.text);
      if (error === null) {
        return {
          prompt: plan.promptKey,
          text: completion.text,
          data,
          usage: { ...total, total_tokens: total.input_tokens + total.output_tokens },
          cost_usd: cost === null ? null : Number(cost.toFixed(10)),
          latency_ms: latency,
          model: plan.spec.model,
          provider: plan.provider.name,
          prompt_version: version.version,
          prompt_digest: version.digest,
          call_ids: callIds,
          attempts: callIds.length,
        } satisfies RunResult;
      }
    }
    return yield* new OutputRejected({ message: `The model kept returning invalid JSON: ${feedback}` });
  });

  const outcome = await Effect.runPromise(Effect.result(program));
  if (Result.isSuccess(outcome)) return outcome.success;
  const failure = outcome.failure;
  switch (failure._tag) {
    case "RunStopped": throw new ApiError(499, "Run stopped.");
    case "ProviderFailed": throw new ApiError(502, failure.message);
    case "OutputRejected": throw new ApiError(422, failure.message);
    case "UsageWriteFailed": throw new ApiError(500, "Could not save the model request in Usage.");
  }
}

export type PromptRunOptions = RunOptions & {
  /** A provider id, or its name as shown in Configure → Providers. */
  provider: string;
  model: string;
  temperature?: number | null;
  maxTokens?: number | null;
  promptVersionId?: string | null;
  retries?: number;
};

/** Run a prompt from application code. Throws ApiError with a safe message. */
export function runPrompt(deps: RunDeps, promptKey: string, variables: Record<string, unknown>, options: PromptRunOptions) {
  const input = runInput.parse({
    prompt_key: promptKey,
    variables,
    provider_id: options.provider,
    model: options.model,
    prompt_version_id: options.promptVersionId,
    temperature: options.temperature,
    max_tokens: options.maxTokens,
    retries: options.retries,
  });
  return run(deps, input, options);
}
