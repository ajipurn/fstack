import { expect, it } from "vitest";
import { modelFamily, replyStats } from "./stats";

it("names the family of a model as each provider spells it", () => {
  expect(modelFamily("gpt-5.4-mini")).toBe("openai");
  expect(modelFamily("o4-mini")).toBe("openai");
  expect(modelFamily("anthropic.claude-sonnet-4-5")).toBe("anthropic");
  expect(modelFamily("gemini-2.5-flash")).toBe("google");
  expect(modelFamily("@cf/meta/llama-3.3-70b")).toBe("meta");
  expect(modelFamily("my-finetune")).toBeUndefined();
});

it("shows a finished reply with its tokens, speed and cost, and no mark for a model it can't name", () => {
  const usage = { input_tokens: 1200, output_tokens: 300, cache_read_tokens: 1000, cache_write_tokens: 0, total_tokens: 1500 };
  const stats = replyStats({ latency_ms: 1500, usage, cost_usd: 0.0021, model: "gpt-5.4-mini" });
  expect(stats.status).toBe("done");
  expect(stats.model).toEqual({ name: "gpt-5.4-mini", provider: "openai", id: "gpt-5.4-mini" });
  expect(stats.usage).toMatchObject({ inputTokens: 1200, cachedTokens: 1000, outputTokens: 300, durationMs: 1500, tokensPerSecond: 200, costUsd: 0.0021 });
  const unpriced = replyStats({ latency_ms: 0, usage: { ...usage, cache_read_tokens: 0 }, cost_usd: null, model: "my-finetune" });
  expect(unpriced.model).toBeUndefined();
  expect(unpriced.usage).toMatchObject({ cachedTokens: undefined, tokensPerSecond: undefined, costUsd: undefined });
  expect(unpriced.pricing).toBeUndefined();
});

it("prices each row of the breakdown at the rates the reply was billed at", () => {
  const usage = { input_tokens: 185, output_tokens: 39, cache_read_tokens: 0, cache_write_tokens: 0, total_tokens: 224 };
  const rates = { input: 0.1, output: 0.5, cache_read: 0.01 };
  expect(replyStats({ latency_ms: 900, usage, cost_usd: 0.000038, model: "gpt-6-luna", rates }).pricing).toEqual({
    input: 0.1,
    output: 0.5,
    cachedInput: 0.01,
  });
  const half = { input: 0.1, output: null, cache_read: null };
  expect(replyStats({ latency_ms: 900, usage, cost_usd: null, model: "m", rates: half }).pricing).toBeUndefined();
});
