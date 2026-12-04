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

// ── shared setup for API tests (providers, settings…) ───────────────────────

import { afterAll, beforeAll } from "bun:test";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import type { Connection } from "mysql2/promise";
import { readConfig } from "../src/config";
import { connectMySQL, ensureDatabase, openDatabase, type Database } from "../src/db";

export const ACCESS_KEY = "integration-example-access-key-32-characters";
export const ORIGIN = "http://localhost:5710";
export const MODELS_DEV_URL = "https://models.dev/api.json";

/** A test config with its own random encryption key. */
export function testConfig(overrides: Record<string, string> = {}) {
  return readConfig({
    APP_ACCESS_KEY: ACCESS_KEY,
    APP_ENVIRONMENT: "test",
    APP_ALLOWED_ORIGINS: ORIGIN,
    APP_ENCRYPTION_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url"),
    APP_LLM_TIMEOUT_SECONDS: "5",
    ...overrides,
  });
}

/**
 * A fresh, migrated database for one test file (TEST_DATABASE_URL), dropped afterwards.
 * Call at the top level of the file; the returned function gives the pool inside tests.
 */
export function useTestDatabase(databaseUrl: string | undefined) {
  const state: { admin?: Connection; database?: Database; close?: () => Promise<void>; name?: string } = {};
  beforeAll(async () => {
    if (!databaseUrl) return;
    const url = new URL(databaseUrl);
    url.pathname = "/";
    state.admin = await connectMySQL(url.href);
    state.name = "fstack_test_" + crypto.randomUUID().replaceAll("-", "");
    url.pathname = "/" + state.name;
    await ensureDatabase(url.href);
    const connection = await connectMySQL(url.href);
    try {
      await migrate(drizzle(connection), {
        migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
        migrationsTable: "fstack_ts_migrations",
      });
    } finally {
      await connection.end();
    }
    const opened = openDatabase(url.href);
    state.database = opened.db;
    state.close = opened.close;
  });
  afterAll(async () => {
    await state.close?.();
    if (state.name) await state.admin?.query("DROP DATABASE IF EXISTS `" + state.name + "`");
    await state.admin?.end();
  });
  return () => state.database!;
}

type Requester = { request: (path: string, init?: RequestInit) => Response | Promise<Response> };

/** Sign in like the dashboard: the session cookie and its CSRF token, as request headers. */
export async function signIn(app: Requester) {
  const login = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify({ key: ACCESS_KEY }),
  });
  const cookie = login.headers.get("Set-Cookie")!.split(";")[0];
  const { csrf_token: csrf } = await login.json() as { csrf_token: string };
  return { Cookie: cookie, "X-CSRF-Token": csrf };
}

/** JSON requests with the given headers: `call("PUT", "/api/…", body)`. */
export function client(app: Requester, headers: Record<string, string>) {
  return (method: string, path: string, payload?: unknown) => app.request(path, {
    method,
    headers: { ...headers, ...(payload === undefined ? {} : { "Content-Type": "application/json" }) },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

/** Routes requests by URL prefix (first match wins); anything else is a test failure. */
export function router(routes: [prefix: string, handler: ProviderFetch][], seen: { url: string; init: RequestInit }[] = []): ProviderFetch {
  return async (url, init) => {
    seen.push({ url, init });
    const route = routes.find(([prefix]) => url.startsWith(prefix));
    if (!route) throw new Error("unexpected request to " + url);
    return route[1](url, init);
  };
}
