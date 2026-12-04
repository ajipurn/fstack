// fstack_ts_llm_calls: one row per provider request, the observability source of truth.
import { randomUUID } from "node:crypto";
import { and, avg, count, desc, eq, gte, lt, sql } from "drizzle-orm";
import type { Database, Executor } from "../db";
import { stamp } from "../db";
import type { Usage } from "../llm/backends";
import { calls, type Rates } from "../schema";

const DAY = 86_400_000;

export type CallSource = "dashboard" | "api" | "job";

export type CallRecord = {
  provider: { id: string | null; name: string; kind: string };
  model: string;
  promptKey: string;
  version: { id: string; version: number; digest: string } | null;
  usage: Usage;
  costUsd: number | null;
  rates: Rates | null;
  latencyMs: number;
  status: "ok" | "error";
  error?: string | null;
  source: CallSource;
  userId?: string | null;
  jobId?: string | null;
  request?: { system: string; user: string } | null;
  response?: string | null;
};

/** Insert one call. Prompt text and output are kept only when `keepPayloads` is on. */
export async function recordCall(db: Executor, call: CallRecord, keepPayloads: boolean) {
  const id = randomUUID();
  await db.insert(calls).values({
    id,
    provider_id: call.provider.id,
    provider_name: call.provider.name.slice(0, 160),
    provider_kind: call.provider.kind,
    model: call.model,
    prompt_key: call.promptKey,
    prompt_version_id: call.version?.id ?? null,
    prompt_version: call.version?.version ?? null,
    prompt_digest: call.version?.digest ?? null,
    status: call.status,
    error: call.error ? call.error.slice(0, 1000) : null,
    ...call.usage,
    cost_usd: call.costUsd,
    pricing: call.rates,
    latency_ms: call.latencyMs,
    source: call.source,
    job_id: call.jobId ?? null,
    user_id: call.userId ?? null,
    request: keepPayloads && call.request ? call.request : null,
    response: keepPayloads ? call.response ?? null : null,
    created_at: stamp(),
  });
  return id;
}

const callFields = {
  id: calls.id,
  provider_name: calls.provider_name,
  provider_kind: calls.provider_kind,
  model: calls.model,
  prompt_key: calls.prompt_key,
  prompt_version: calls.prompt_version,
  status: calls.status,
  error: calls.error,
  input_tokens: calls.input_tokens,
  output_tokens: calls.output_tokens,
  cache_read_tokens: calls.cache_read_tokens,
  cache_write_tokens: calls.cache_write_tokens,
  cost_usd: calls.cost_usd,
  latency_ms: calls.latency_ms,
  source: calls.source,
  job_id: calls.job_id,
  created_at: calls.created_at,
};

export type CallsQuery = { limit: number; prompt?: string; status?: "ok" | "error" | ""; before?: string };

export function recentCalls(db: Executor, query: CallsQuery) {
  return db.select(callFields).from(calls)
    .where(and(
      query.prompt ? eq(calls.prompt_key, query.prompt) : undefined,
      query.status ? eq(calls.status, query.status) : undefined,
      query.before ? lt(calls.created_at, query.before) : undefined,
    ))
    .orderBy(desc(calls.created_at), desc(calls.id)).limit(Math.max(1, Math.min(query.limit, 200)));
}

export async function callDetail(db: Executor, id: string) {
  const [call] = await db.select({
    ...callFields,
    provider_id: calls.provider_id,
    prompt_version_id: calls.prompt_version_id,
    prompt_digest: calls.prompt_digest,
    user_id: calls.user_id,
    pricing: calls.pricing,
    request: calls.request,
    response: calls.response,
  }).from(calls).where(eq(calls.id, id)).limit(1);
  if (!call) return undefined;
  return { ...call, request: (call.request ?? null) as { system: string; user: string } | null };
}

/** Delete every recorded call (tokens, cost, payloads). Returns how many. */
export async function clearCalls(db: Executor) {
  const [result] = await db.delete(calls);
  return result.affectedRows;
}

const zeros = { calls: 0, cost_usd: 0, tokens: 0, errors: 0, avg_latency_ms: 0 };
const sum = (value: ReturnType<typeof sql>) => sql`coalesce(sum(${value}), 0)`.mapWith(Number);
const metrics = {
  calls: count().as("call_count"),
  cost_usd: sum(sql`${calls.cost_usd}`).as("total_cost"),
  tokens: sum(sql`${calls.input_tokens} + ${calls.output_tokens}`),
  errors: sum(sql`${calls.status} = 'error'`),
  avg_latency_ms: sql`coalesce(${avg(calls.latency_ms)}, 0)`.mapWith(Number),
};
const dayOf = sql<string>`substring(${calls.created_at}, 1, 10)`;

function percentile(sorted: number[], q: number) {
  return sorted[Math.max(0, Math.ceil(sorted.length * q) - 1)] ?? 0;
}

export async function usageSummary(db: Database, days: number, now = Date.now()) {
  const since = new Date((Math.floor(now / DAY) - days + 1) * DAY).toISOString();
  const inRange = gte(calls.created_at, since);
  const read = async (tx: Executor) => {
    const [totals] = await tx.select({
      calls: metrics.calls,
      errors: metrics.errors,
      input_tokens: sum(sql`${calls.input_tokens}`),
      output_tokens: sum(sql`${calls.output_tokens}`),
      cache_read_tokens: sum(sql`${calls.cache_read_tokens}`),
      cost_usd: metrics.cost_usd,
      unpriced_calls: sum(sql`${calls.cost_usd} is null`),
    }).from(calls).where(inRange);
    const daily = await tx.select({ day: dayOf, ...metrics }).from(calls).where(inRange).groupBy(dayOf);
    const byModel = await tx.select({ model: calls.model, provider_name: calls.provider_name, ...metrics })
      .from(calls).where(inRange).groupBy(calls.model, calls.provider_name)
      .orderBy(desc(metrics.cost_usd), desc(metrics.calls)).limit(20);
    const byPrompt = await tx.select({ prompt_key: calls.prompt_key, ...metrics }).from(calls).where(inRange)
      .groupBy(calls.prompt_key).orderBy(desc(metrics.cost_usd), desc(metrics.calls)).limit(20);
    const latencies = await tx.select({ ms: calls.latency_ms }).from(calls).where(and(inRange, eq(calls.status, "ok")))
      .orderBy(desc(calls.created_at)).limit(5000);
    return { totals, daily, byModel, byPrompt, latencies };
  };
  const { totals, daily, byModel, byPrompt, latencies } =
    await db.transaction(read, { isolationLevel: "repeatable read", accessMode: "read only" });
  const byDate = new Map(daily.map((row) => [row.day, row]));
  const by_day = Array.from({ length: days }, (_, i) => {
    const day = new Date(Date.parse(since) + i * DAY).toISOString().slice(0, 10);
    return byDate.get(day) ?? { day, ...zeros };
  });
  const sorted = latencies.map(({ ms }) => ms).sort((a, b) => a - b);
  return {
    days,
    since,
    generated_at: stamp(),
    totals: {
      ...totals,
      error_rate: totals.calls ? totals.errors / totals.calls : 0,
      p50_latency_ms: percentile(sorted, 0.5),
      p95_latency_ms: percentile(sorted, 0.95),
    },
    by_day,
    by_model: byModel,
    by_prompt: byPrompt,
  };
}
