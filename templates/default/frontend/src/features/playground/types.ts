import type { Effort } from "@/components/pui/blocks/model-picker/model-picker";
import type { RunResult } from "../../lib/types";

/** A tool a model may call (GET /playground/tools). Only read-only ones run in the Playground. */
export type PlaygroundTool = { name: string; description: string; read_only: boolean };

export type ChatMessage = { role: "user" | "assistant"; content: string; attachments?: string[] };

export type PlaygroundChat = {
  provider_id: string;
  model: string;
  system: string;
  messages: ChatMessage[];
  variables: Record<string, string>;
  prompt_version_id?: string;
  tools: string[];
  temperature?: number;
  max_tokens?: number;
  reasoning_effort?: Effort;
  retries?: number;
};

export type ToolRun = { name: string; arguments: Record<string, unknown>; output: string; ok: boolean };

export type PlaygroundReply = {
  message: { role: "assistant"; content: string };
  /** What the provider returned of the model's reasoning, if anything. */
  reasoning: string | null;
  tool_calls: ToolRun[];
  finish_reason: string | null;
  usage: RunResult["usage"];
  cost_usd: number | null;
  /** What the answer's call was billed at, USD per 1M tokens; null when unpriced. */
  rates: { input: number | null; output: number | null; cache_read: number | null } | null;
  latency_ms: number;
  model: string;
  provider: string;
  prompt: { key: string; version: number } | null;
  call_ids: string[];
};

/** A tool call of a streamed turn, as it starts and as it ends. */
export type StreamedTool = {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  status: "running" | "done" | "error";
  output?: string;
};

/** One line of `POST /playground/chat/stream`. */
export type PlaygroundEvent =
  | { type: "reasoning"; delta: string }
  | { type: "text"; delta: string }
  | { type: "tool"; tool: StreamedTool }
  | { type: "done"; reply: PlaygroundReply }
  | { type: "error"; message: string; status: number };
