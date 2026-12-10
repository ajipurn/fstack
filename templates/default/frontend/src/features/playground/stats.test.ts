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
});
