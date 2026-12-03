import { z } from "@hono/zod-openapi";

const n = z.number();
const count = n.int().nonnegative();
const id = z.uuid();
const nullableNumber = n.nullable();
export const PROMPT_KEY = "summarize";
export const PROVIDER_ID = "openai-compatible";

export const errorResponse = {
  description: "Request failed",
  content: { "application/json": { schema: z.object({
    detail: z.string(),
    issues: z.array(z.object({ field: z.string(), message: z.string() })).optional(),
  }) } },
};

export const loginInput = z.object({ key: z.string().min(1).max(512) });
export const loginResult = z.object({ csrf_token: z.string() });
export const session = loginResult.extend({ via: z.enum(["dashboard", "api"]) });

export const provider = z.object({
  id: z.literal(PROVIDER_ID),
  name: z.string(),
  enabled: z.boolean(),
  models: z.array(z.string()),
});

export const prompt = z.object({
  key: z.literal(PROMPT_KEY),
  name: z.string(),
  version: z.number().int().positive(),
});

export const runInput = z.object({
  prompt_key: z.literal(PROMPT_KEY),
  provider_id: z.literal(PROVIDER_ID),
  model: z.string().trim().min(1).max(191),
  variables: z.object({ text: z.string().min(1).max(32_000).refine((text) => text.trim().length > 0) }),
  temperature: n.min(0).max(2).optional(),
  max_tokens: n.int().min(1).max(100_000).optional(),
});

const tokens = z.object({
  input_tokens: count,
  output_tokens: count,
  cache_read_tokens: count,
  cache_write_tokens: count,
});
export const runResult = z.object({
  prompt: z.string(),
  text: z.string(),
  usage: tokens.extend({ total_tokens: count }),
  cost_usd: nullableNumber,
  latency_ms: count,
  model: z.string(),
  provider: z.string(),
  prompt_version: count,
  prompt_digest: z.string(),
  call_ids: z.array(id),
});

export const daysQuery = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
});
export const callsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  prompt: z.string().max(64).optional(),
  status: z.enum(["ok", "error"]).optional(),
});
export const callId = z.object({ id });

export const call = tokens.extend({
  id,
  provider_name: z.string(),
  provider_kind: z.string(),
  model: z.string(),
  prompt_key: z.string(),
  prompt_version: count,
  status: z.enum(["ok", "error"]),
  error: z.string().nullable(),
  cost_usd: nullableNumber,
  latency_ms: count,
  source: z.enum(["dashboard", "api"]),
  created_at: z.iso.datetime(),
});
export const detail = call.extend({
  prompt_digest: z.string(),
  pricing: z.object({
    catalog_id: z.string(),
    model_id: z.string(),
    input: n,
    output: n,
    cache_read: nullableNumber,
    cache_write: z.null(),
    source: z.literal("manual"),
  }).nullable(),
});

const metrics = z.object({
  calls: count,
  cost_usd: n,
  tokens: count,
  errors: count,
  avg_latency_ms: n,
});
export const usage = z.object({
  days: count,
  totals: tokens.omit({ cache_write_tokens: true }).extend({
    calls: count,
    errors: count,
    error_rate: n,
    cost_usd: n,
    unpriced_calls: count,
    p50_latency_ms: count,
    p95_latency_ms: count,
  }),
  by_day: z.array(metrics.extend({ day: z.iso.date() })),
  by_model: z.array(metrics.extend({ model: z.string(), provider_name: z.string() })),
  by_prompt: z.array(metrics.extend({ prompt_key: z.string() })),
});

export type Session = z.infer<typeof session>;
export type Prompt = z.infer<typeof prompt>;
export type Provider = z.infer<typeof provider>;
export type RunInput = z.infer<typeof runInput>;
export type RunResult = z.infer<typeof runResult>;
export type UsageSummary = z.infer<typeof usage>;
export type LlmCall = z.infer<typeof call>;
export type LlmCallDetail = z.infer<typeof detail>;
