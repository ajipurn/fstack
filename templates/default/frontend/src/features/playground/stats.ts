import type { GenerationProvider, GenerationStatsProps } from "pui/generation-stats";
import type { PlaygroundReply } from "./types";

export type ReplyStats = Pick<PlaygroundReply, "latency_ms" | "usage" | "cost_usd" | "model">;

const FAMILIES: [RegExp, GenerationProvider][] = [
  [/claude|anthropic/i, "anthropic"],
  [/gpt|openai|chatgpt|(^|[./])o\d/i, "openai"],
  [/gemini|gemma/i, "google"],
  [/grok/i, "xai"],
  [/mistral|magistral|codestral|devstral|pixtral/i, "mistral"],
  [/deepseek/i, "deepseek"],
  [/llama/i, "meta"],
  [/qwen|qwq/i, "qwen"],
];

/** The family pui draws a mark for, from a model id as any provider names it
 * (`gpt-5.4-mini`, `anthropic.claude-…` on Bedrock, `@cf/meta/llama-…`). */
export function modelFamily(model: string): GenerationProvider | undefined {
  return FAMILIES.find(([pattern]) => pattern.test(model))?.[1];
}

export function statsModel(model: string): GenerationStatsProps["model"] {
  const provider = modelFamily(model);
  return provider && { name: model, provider, id: model };
}

/** A reply as pui's GenerationStats shows it. The Playground doesn't stream, so the first token
 * arrives with the whole answer. Always a `status`: without one, GenerationStats plays its demo. */
export function replyStats({ latency_ms, usage, cost_usd, model }: ReplyStats): GenerationStatsProps {
  return {
    status: "done",
    model: statsModel(model),
    usage: {
      inputTokens: usage.input_tokens,
      cachedTokens: usage.cache_read_tokens || undefined,
      outputTokens: usage.output_tokens,
      ttftMs: latency_ms,
      durationMs: latency_ms,
      tokensPerSecond: latency_ms > 0 ? usage.output_tokens / (latency_ms / 1000) : undefined,
      costUsd: cost_usd ?? undefined,
    },
  };
}
