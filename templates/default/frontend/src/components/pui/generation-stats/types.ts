import type { ReactNode } from "react";

export type GenerationStatus = "idle" | "waiting" | "streaming" | "done" | "stopped" | "error";

export type GenerationProvider = "anthropic" | "openai" | "google" | "xai" | "mistral" | "deepseek" | "meta" | "qwen";

export interface GenerationModel {
  name: string;
  /** Draws the provider's mark before the name. Leave it out for a model pui has no mark for (a local or custom deployment): the name shows alone. */
  provider?: GenerationProvider;
  /** The API id, used in the copied JSON. */
  id?: string;
}

/** Token counts and timings for one response. Every field is optional; speed and cost are derived when left out. */
export interface GenerationUsage {
  /** Input tokens, cached ones included. */
  inputTokens?: number;
  cachedTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  ttftMs?: number;
  durationMs?: number;
  tokensPerSecond?: number;
  costUsd?: number;
}

/** USD per million tokens. */
export interface GenerationPricing {
  input: number;
  cachedInput?: number;
  output: number;
}

export interface GenerationStatsProps {
  status?: GenerationStatus;
  model?: GenerationModel;
  startedAt?: number;
  usage?: GenerationUsage;
  pricing?: GenerationPricing;
  speedSamples?: number[];
  error?: string;
  onRetry?: () => void;
  variant?: "card" | "inline";
  expanded?: boolean;
  defaultExpanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  note?: ReactNode;
  className?: string;
}

/** One frame of a simulated stream, in exactly the shape GenerationStats takes. */
export interface GenerationFrame {
  model: GenerationModel;
  pricing: GenerationPricing;
  status: GenerationStatus;
  startedAt: number;
  usage: GenerationUsage;
  error?: string;
  speedSamples?: number[];
}
