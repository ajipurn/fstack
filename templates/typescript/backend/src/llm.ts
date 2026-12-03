import { createHash, randomUUID } from "node:crypto";
import { Clock, Data, Effect, Random, Result, Schedule } from "effect";
import { z } from "zod";
import type { Config } from "./config";
import { PROMPT_KEY, PROVIDER_ID, type Provider, type RunInput } from "./contracts";
import type { Database } from "./db";
import { calls, type Rates } from "./schema";

export const PROMPT = {
  key: PROMPT_KEY,
  name: "Summarize",
  version: 1,
  system: "Summarize the supplied text in a short, faithful paragraph. Return plain text.",
} as const;

export const PROMPT_DIGEST = createHash("sha256").update(JSON.stringify(PROMPT)).digest("hex");
const PROVIDER_NAME = "OpenAI-compatible";
const RUN_TIMEOUT_MS = 90_000;
const MAX_RETRIES = 2;

const tokens = z.number().int().min(0).max(4_294_967_295);
const providerResponse = z.object({
  choices: z.tuple([z.object({ message: z.object({ content: z.string() }) })], z.unknown()),
  usage: z.object({
    prompt_tokens: tokens,
    completion_tokens: tokens,
    prompt_tokens_details: z.object({ cached_tokens: tokens.optional() }).nullish(),
  }).nullish(),
});
const providerError = z.object({
  error: z.object({ code: z.string(), type: z.string().nullish() }),
});

class ProviderUnavailable extends Data.TaggedError("ProviderUnavailable") {
  readonly message = "Set APP_LLM_MODEL and APP_LLM_API_KEY in backend/.env.";
}
class InvalidModel extends Data.TaggedError("InvalidModel") {
  readonly message = "Select the configured model.";
}
class RunStopped extends Data.TaggedError("RunStopped") {
  readonly message = "Run stopped.";
}
class ProviderTimedOut extends Data.TaggedError("ProviderTimedOut") {
  readonly message = "The model provider timed out.";
}
class ProviderTransportError extends Data.TaggedError("ProviderTransportError") {
  readonly message = "Could not read a model response.";
}
class InvalidProviderResponse extends Data.TaggedError("InvalidProviderResponse") {
  readonly message = "The model provider returned an unexpected response.";
}
class ProviderRejected extends Data.TaggedError("ProviderRejected")<{
  readonly message: string;
}> {}
class RetryableRejection extends Data.TaggedError("RetryableRejection")<{
  readonly message: string;
  readonly retryAfter: string | null;
}> {}
class UsageWriteFailed extends Data.TaggedError("UsageWriteFailed") {
  readonly message = "Could not save the model request in Usage.";
}

export type ProviderFetch = (url: string, init: RequestInit) => Promise<Response>;

type Usage = {
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
};

function price(usage: Usage, config: Config["llm"]) {
  const { inputRate, outputRate, cacheReadRate, model } = config;
  if (inputRate === undefined || outputRate === undefined ||
      (usage.cache_read_tokens > 0 && cacheReadRate === undefined)) return null;

  const rates: Rates = {
    catalog_id: PROVIDER_ID,
    model_id: model,
    input: inputRate,
    output: outputRate,
    cache_read: cacheReadRate ?? null,
    cache_write: null,
    source: "manual",
  };
  const uncached = usage.input_tokens - usage.cache_read_tokens;
  return {
    rates,
    amount: Number(((uncached * inputRate + usage.output_tokens * outputRate +
      usage.cache_read_tokens * (cacheReadRate ?? 0)) / 1_000_000).toFixed(10)),
  };
}

export function provider(config: Config["llm"]): Provider {
  return {
    id: PROVIDER_ID,
    name: PROVIDER_NAME,
    enabled: Boolean(config.model && config.key),
    models: config.model ? [config.model] : [],
  };
}

async function rejected(response: Response) {
  const message = "The model provider returned HTTP " + response.status + ".";
  if (response.status === 429 || response.status === 503) {
    const parsed = providerError.safeParse(await response.json().catch(() => null));
    if (parsed.success) {
      const { code, type } = parsed.data.error;
      const quota = type === "insufficient_quota" || type === "billing_hard_limit_reached";
      const rateLimited = response.status === 429 && (code === "rate_limit_exceeded" || code === "slow_down");
      const overloaded = response.status === 503 && code === "server_is_overloaded";
      if (!quota && (rateLimited || overloaded)) {
        return new RetryableRejection({ message, retryAfter: response.headers.get("Retry-After") });
      }
    }
  } else {
    await response.body?.cancel().catch(() => {});
  }
  return new ProviderRejected({ message });
}

function providerRequest(
  config: Config["llm"],
  input: RunInput,
  callerSignal: AbortSignal,
  send: ProviderFetch,
) {
  return Effect.tryPromise({
    try: async (signal): Promise<Result.Result<
      z.infer<typeof providerResponse>,
      RunStopped | ProviderRejected | RetryableRejection | InvalidProviderResponse
    >> => {
      if (callerSignal.aborted) return Result.fail(new RunStopped());
      const response = await send(config.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + config.key },
        body: JSON.stringify({
          model: config.model,
          messages: [{ role: "system", content: PROMPT.system }, { role: "user", content: input.variables.text }],
          temperature: input.temperature,
          max_completion_tokens: input.max_tokens,
        }),
        redirect: "error",
        signal,
      });
      if (!response.ok) return Result.fail(await rejected(response));
      const parsed = providerResponse.safeParse(await response.json().catch(() => null));
      return parsed.success ? Result.succeed(parsed.data) : Result.fail(new InvalidProviderResponse());
    },
    catch: () => new ProviderTransportError(),
  }).pipe(Effect.flatMap(Effect.fromResult));
}

function retryAfterMs(header: string | null, now: number) {
  const value = header?.trim();
  if (!value) return 0;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : 0;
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

export const runPrompt = Effect.fn("runPrompt")(function* (
  db: Database,
  config: Config["llm"],
  input: RunInput,
  source: "dashboard" | "api",
  callerSignal: AbortSignal,
  send: ProviderFetch,
) {
  if (!provider(config).enabled) return yield* new ProviderUnavailable();
  if (input.model !== config.model) return yield* new InvalidModel();

  const callIds: string[] = [];
  const started = yield* Clock.monotonicTimeNanos;
  const remaining = Clock.monotonicTimeNanos.pipe(
    Effect.map((now) => RUN_TIMEOUT_MS - Number(now - started) / 1_000_000),
  );
  const attempt = Effect.gen(function* () {
    if (callerSignal.aborted) return yield* new RunStopped();
    const budget = yield* remaining;
    if (budget <= 0) return yield* new ProviderTimedOut();

    const attemptStart = yield* Clock.monotonicTimeNanos;
    // A dispatched request uses the run deadline, independent of a browser disconnect.
    const outcome = yield* providerRequest(config, input, callerSignal, send).pipe(
      Effect.timeoutOrElse({ duration: budget, orElse: () => Effect.fail(new ProviderTimedOut()) }),
      Effect.result,
    );
    const failure = Result.isFailure(outcome) ? outcome.failure : null;
    if (failure?._tag === "RunStopped") return yield* failure;
    const reported = Result.isSuccess(outcome) ? outcome.success.usage : null;
    const usage = {
      input_tokens: reported?.prompt_tokens ?? 0,
      output_tokens: reported?.completion_tokens ?? 0,
      cache_read_tokens: reported ? Math.min(reported.prompt_tokens, reported.prompt_tokens_details?.cached_tokens ?? 0) : 0,
      cache_write_tokens: 0,
    };
    const billing = reported ? price(usage, config) : null;
    const latency = Math.round(Number((yield* Clock.monotonicTimeNanos) - attemptStart) / 1_000_000);
    const id = randomUUID();

    // Commit the attempt before exposing a failure to the retry policy.
    yield* Effect.tryPromise({
      try: async () => await db.insert(calls).values({
        id,
        provider_name: PROVIDER_NAME,
        provider_kind: "openai",
        model: config.model,
        prompt_key: PROMPT.key,
        prompt_version: PROMPT.version,
        prompt_digest: PROMPT_DIGEST,
        status: failure ? "error" : "ok",
        error: failure?.message ?? null,
        ...usage,
        cost_usd: billing?.amount ?? null,
        pricing: billing?.rates ?? null,
        latency_ms: latency,
        source,
        created_at: new Date().toISOString(),
      }),
      catch: () => new UsageWriteFailed(),
    });
    callIds.push(id);
    if (Result.isFailure(outcome)) return yield* outcome.failure;
    return { text: outcome.success.choices[0].message.content, usage, billing, latency };
  });

  type AttemptError = Effect.Error<typeof attempt>;
  const retries = Schedule.recurs(MAX_RETRIES).pipe(
    Schedule.while(({ input: failure, attempt }: Schedule.Metadata<number, AttemptError>) => Effect.gen(function* () {
      if (failure._tag !== "RetryableRejection") return false;
      if (callerSignal.aborted) return yield* new RunStopped();
      const now = yield* Clock.currentTimeMillis;
      const jitter = yield* Random.nextIntBetween(0, 100);
      const backoff = 250 * 2 ** (attempt - 1);
      const delay = Math.max(backoff, retryAfterMs(failure.retryAfter, now)) + jitter;
      if (delay >= (yield* remaining)) return false;
      yield* Effect.raceFirst(Effect.sleep(delay), waitForStop(callerSignal));
      return true;
    })),
  );
  const { text, usage, billing, latency } = yield* attempt.pipe(Effect.retry(retries));
  return {
    prompt: PROMPT.key,
    text,
    usage: { ...usage, total_tokens: usage.input_tokens + usage.output_tokens },
    cost_usd: billing?.amount ?? null,
    latency_ms: latency,
    model: config.model,
    provider: PROVIDER_NAME,
    prompt_version: PROMPT.version,
    prompt_digest: PROMPT_DIGEST,
    call_ids: callIds,
  };
});

export type RunError = Effect.Error<ReturnType<typeof runPrompt>>;
