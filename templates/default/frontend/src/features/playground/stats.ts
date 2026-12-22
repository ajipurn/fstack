import type { GenerationProvider, GenerationStatsProps } from "@/components/pui/generation-stats/generation-stats";
import type { PlaygroundReply } from "./types";

/** `rates` and `first_token_ms` are missing from stats saved before replies carried them. */
export type ReplyStats = Pick<PlaygroundReply, "latency_ms" | "usage" | "cost_usd" | "model"> & {
  rates?: PlaygroundReply["rates"];
  /** When the first piece of the answer arrived, after the turn was sent (a streamed turn). */
  first_token_ms?: number;
};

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
export function replyStats({ latency_ms, usage, cost_usd, model, rates, first_token_ms }: ReplyStats): GenerationStatsProps {
  // A streamed reply knows its first token; one answered whole arrived all at once.
  const ttft = first_token_ms ?? latency_ms;
  const writing = latency_ms - ttft;
  return {
    status: "done",
    model: statsModel(model),
    // The breakdown's rate and cost per row; the total stays the cost the call was billed.
    pricing:
      rates?.input != null && rates.output != null
        ? { input: rates.input, output: rates.output, cachedInput: rates.cache_read ?? undefined }
        : undefined,
    usage: {
      inputTokens: usage.input_tokens,
      cachedTokens: usage.cache_read_tokens || undefined,
      outputTokens: usage.output_tokens,
      ttftMs: ttft,
      durationMs: latency_ms,
      tokensPerSecond:
        writing > 0 ? usage.output_tokens / (writing / 1000) : latency_ms > 0 ? usage.output_tokens / (latency_ms / 1000) : undefined,
      costUsd: cost_usd ?? undefined,
    },
  };
}
