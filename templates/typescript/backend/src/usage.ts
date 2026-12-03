import { and, avg, count, desc, eq, gte, sql } from "drizzle-orm";
import type { Database } from "./db";
import { calls } from "./schema";

const DAY = 86_400_000;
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
  created_at: calls.created_at,
};

export function recentCalls(db: Database, query: { limit: number; prompt?: string; status?: "ok" | "error" }) {
  return db.select(callFields).from(calls)
    .where(and(
      query.prompt ? eq(calls.prompt_key, query.prompt) : undefined,
      query.status ? eq(calls.status, query.status) : undefined,
    ))
    .orderBy(desc(calls.created_at), desc(calls.id)).limit(query.limit);
}

export async function callDetail(db: Database, id: string) {
  const [call] = await db.select({ ...callFields, prompt_digest: calls.prompt_digest, pricing: calls.pricing })
    .from(calls).where(eq(calls.id, id)).limit(1);
  return call;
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
  const cutoff = new Date((Math.floor(now / DAY) - days + 1) * DAY).toISOString();
  const inRange = gte(calls.created_at, cutoff);
  const [[totals], daily, by_model, by_prompt, latencies] = await db.transaction(async (tx) => {
    const totals = await tx.select({
      calls: metrics.calls,
      errors: metrics.errors,
      input_tokens: sum(sql`${calls.input_tokens}`),
      output_tokens: sum(sql`${calls.output_tokens}`),
      cache_read_tokens: sum(sql`${calls.cache_read_tokens}`),
      cost_usd: metrics.cost_usd,
      unpriced_calls: sum(sql`${calls.cost_usd} is null`),
    }).from(calls).where(inRange);
    const daily = await tx.select({ day: dayOf, ...metrics }).from(calls).where(inRange).groupBy(dayOf);
    const models = await tx.select({ model: calls.model, provider_name: calls.provider_name, ...metrics })
      .from(calls).where(inRange).groupBy(calls.model, calls.provider_name)
      .orderBy(desc(metrics.cost_usd), desc(metrics.calls)).limit(20);
    const prompts = await tx.select({ prompt_key: calls.prompt_key, ...metrics }).from(calls).where(inRange)
      .groupBy(calls.prompt_key).orderBy(desc(metrics.cost_usd), desc(metrics.calls)).limit(20);
    const latencies = await tx.select({ ms: calls.latency_ms }).from(calls).where(and(inRange, eq(calls.status, "ok")))
      .orderBy(desc(calls.created_at)).limit(5000);
    return [totals, daily, models, prompts, latencies] as const;
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
  const byDate = new Map(daily.map((row) => [row.day, row]));
  const by_day = Array.from({ length: days }, (_, i) => {
    const day = new Date(Date.parse(cutoff) + i * DAY).toISOString().slice(0, 10);
    return byDate.get(day) ?? { day, ...zeros };
  });
  const sorted = latencies.map(({ ms }) => ms).sort((a, b) => a - b);
  return {
    days,
    totals: {
      ...totals,
      error_rate: totals.calls ? totals.errors / totals.calls : 0,
      p50_latency_ms: percentile(sorted, 0.5),
      p95_latency_ms: percentile(sorted, 0.95),
    },
    by_day,
    by_model,
    by_prompt,
  };
}
