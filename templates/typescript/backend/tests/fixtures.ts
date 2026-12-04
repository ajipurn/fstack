import type { ProviderFetch } from "../src/llm/backends";
import type { Rates } from "../src/schema";

export const PROVIDER_KEY = "sk-test-1234567890abcdef";

/** A slice of models.dev: tiers, cache rates and output limits the tests rely on. */
export const MODELS_DEV = {
  openai: {
    id: "openai",
    models: {
      "gpt-test-mini": {
        id: "gpt-test-mini",
        name: "GPT Test Mini",
        cost: { input: 0.25, output: 2.0, cache_read: 0.025 },
        limit: { context: 400000, output: 128000 },
        reasoning: true,
      },
    },
  },
  anthropic: {
    id: "anthropic",
    models: {
      "claude-test": {
        id: "claude-test",
        name: "Claude Test",
        cost: {
          input: 1.0, output: 5.0, cache_read: 0.1, cache_write: 1.25,
          tiers: [{ input: 2.0, output: 10.0, tier: { type: "context", size: 200000 } }],
        },
        limit: { context: 1000000, output: 64000 },
      },
    },
  },
  "amazon-bedrock": {
    id: "amazon-bedrock",
    models: {
      "anthropic.claude-test-v1:0": {
        id: "anthropic.claude-test-v1:0",
        name: "Claude Test (Bedrock)",
        cost: { input: 1.0, output: 5.0 },
        limit: { context: 200000, output: 8192 },
      },
    },
  },
};

export const GATEWAY = {
  "gateway-test": { id: "gateway-test", models: { "gpt-test-mini": { id: "gpt-test-mini", cost: { input: 0.3, output: 2.4 } } } },
};

export const rates = (overrides: Partial<Rates>): Rates => ({
  catalog_id: "openai", model_id: "gpt-test-mini", input: 0.25, output: 2.0, cache_read: 0.025, cache_write: null,
  tiers: [], source: "models.dev", output_limit: null, ...overrides,
});

type ChatRequest = { model: string; messages: { role: string; content: string }[]; temperature?: number; max_tokens?: number };

/** Answers OpenAI Chat Completions and /models requests, like a provider would. */
export class FakeOpenAI {
  replies: string[] = [];
  requests: ChatRequest[] = [];
  headers: Headers[] = [];
  /** HTTP statuses to answer with before succeeding. */
  failures: number[] = [];
  usage = { prompt_tokens: 1200, completion_tokens: 300, total_tokens: 1500 };
  catalog = ["gpt-test-mini", "text-embedding-test", "gpt-test-large"];

  send: ProviderFetch = async (url, init) => {
    const headers = new Headers(init.headers);
    if ((init.method ?? "GET") === "GET" && url.endsWith("/models")) {
      return Response.json({ object: "list", data: this.catalog.map((id) => ({ id, object: "model", created: 0, owned_by: "test" })) });
    }
    this.headers.push(headers);
    this.requests.push(JSON.parse(String(init.body)) as ChatRequest);
    const failure = this.failures.shift();
    if (failure) return Response.json({ error: { message: "simulated failure", type: "test" } }, { status: failure });
    return Response.json({
      id: "chatcmpl-test",
      object: "chat.completion",
      created: 0,
      model: "gpt-test-mini",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: this.replies.shift() ?? "OK" } }],
      usage: this.usage,
    });
  };
}
