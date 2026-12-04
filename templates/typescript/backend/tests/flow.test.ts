import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { createApp } from "../src/app";
import { readConfig } from "../src/config";
import { loginResult, runResult, usage } from "../src/contracts";
import { connectMySQL, ensureDatabase, openDatabase } from "../src/db";
import { runPrompt, type ProviderFetch } from "../src/llm";
import { calls } from "../src/schema";

const databaseUrl = process.env.TEST_DATABASE_URL;
const schema = "fstack_test_" + randomUUID().replaceAll("-", "");
const accessKey = "integration-example-access-key-32-characters";
const origin = "http://localhost:5710";
const config = readConfig({
  APP_ACCESS_KEY: accessKey,
  APP_ENVIRONMENT: "test",
  APP_ALLOWED_ORIGINS: origin,
  APP_LLM_API_KEY: "integration-example-provider-key",
  APP_LLM_MODEL: "test-model",
  APP_LLM_INPUT_RATE: "2",
  APP_LLM_OUTPUT_RATE: "8",
  APP_LLM_CACHE_READ_RATE: "1",
});

const output = () => Response.json({
  choices: [{ message: { content: "A short summary." } }],
  usage: { prompt_tokens: 10, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 2 } },
});
const rejection = (code: string, status: number, retryAfter?: string) =>
  Response.json({ error: { code } }, { status, headers: retryAfter ? { "Retry-After": retryAfter } : {} });

test("publishes the documented API without querying MySQL", async () => {
  const db = openDatabase("mysql://user:pass@127.0.0.1:1/unused");
  try {
    const app = createApp(db.db, config);
    const response = await app.request("/api/openapi.json");
    expect(response.status).toBe(200);
    const spec = await response.json() as { paths: Record<string, unknown> };
    expect(Object.keys(spec.paths)).toContain("/api/runs");
    expect(Object.keys(spec.paths)).toContain("/api/usage/calls/{id}");
    expect((await createApp(db.db, { ...config, environment: "production" })
      .request("/api/openapi.json")).status).toBe(404);
  } finally {
    await db.close();
  }
});

let admin: Awaited<ReturnType<typeof connectMySQL>> | undefined;
let database: ReturnType<typeof openDatabase> | undefined;
let created = false;
beforeAll(async () => {
  if (!databaseUrl) return;
  const url = new URL(databaseUrl);
  url.pathname = "/";
  admin = await connectMySQL(url.href);
  url.pathname = "/" + schema;
  created = await ensureDatabase(url.href);
  expect(created).toBe(true);
  expect(await ensureDatabase(url.href)).toBe(false);
  const connection = await connectMySQL(url.href);
  try {
    await migrate(drizzle(connection), {
      migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
      migrationsTable: "fstack_ts_migrations",
    });
  } finally {
    await connection.end();
  }
  database = openDatabase(url.href);
});
afterAll(async () => {
  await database?.close();
  if (created) await admin?.query("DROP DATABASE `" + schema + "`");
  await admin?.end();
});

test.skipIf(!databaseUrl)("signs in, records successful and failed model calls, and serves dashboard usage", async () => {
  const requests: { model: string; messages: { role: string; content: string }[] }[] = [];
  const send: ProviderFetch = async (url, init) => {
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer integration-example-provider-key");
    const request = JSON.parse(String(init.body));
    requests.push(request);
    if (request.messages[1].content === "fail") return new Response("private provider details", { status: 429 });
    return output();
  };
  const app = createApp(database!.db, config, send);
  const post = (path: string, payload: unknown, headers?: Record<string, string>) =>
    app.request(path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(payload) });

  expect((await app.request("/api/usage/summary")).status).toBe(401);
  expect((await post("/api/auth/login", { key: accessKey }, { Origin: "https://example.invalid" })).status).toBe(403);
  expect((await post("/api/auth/login", { key: "invalid" }, { Origin: origin })).status).toBe(401);
  const login = await post("/api/auth/login", { key: accessKey }, { Origin: origin });
  expect(login.status).toBe(200);
  const cookieHeader = login.headers.get("Set-Cookie")!;
  expect(cookieHeader).toContain("HttpOnly");
  expect(cookieHeader).toContain("SameSite=Strict");
  const cookie = cookieHeader.split(";")[0];
  const csrf = loginResult.parse(await login.json()).csrf_token;
  const headers = { Cookie: cookie, "X-CSRF-Token": csrf };
  expect(await (await app.request("/api/auth/me", { headers })).json()).toEqual({ via: "dashboard", csrf_token: csrf });
  expect((await app.request("/api/auth/me", { headers: { Authorization: "Bearer " + accessKey } })).status).toBe(200);

  const body = { prompt_key: "summarize", provider_id: "openai-compatible", model: "test-model", variables: { text: "Original text." } };
  expect((await post("/api/runs", body, { Cookie: cookie })).status).toBe(403);
  expect((await post("/api/runs", { ...body, variables: { text: " " } }, headers)).status).toBe(400);
  expect(requests).toHaveLength(0);

  const run = await post("/api/runs", body, headers);
  expect(run.status).toBe(200);
  const result = runResult.parse(await run.json());
  expect(result.text).toBe("A short summary.");
  expect(result.usage.total_tokens).toBe(14);
  expect(result.cost_usd).toBe(0.00005);
  expect(requests[0].messages[1]).toEqual({ role: "user", content: body.variables.text });
  const failed = await post("/api/runs", { ...body, variables: { text: "fail" } }, headers);
  expect(failed.status).toBe(502);
  expect(await failed.text()).not.toContain("private provider details");
  expect(requests).toHaveLength(2);

  const summary = await app.request("/api/usage/summary?days=7", { headers });
  expect(summary.status).toBe(200);
  const report = usage.parse(await summary.json());
  expect(report.by_day).toHaveLength(7);
  expect(report.by_day.at(-1)?.calls).toBe(2);
  expect(report.by_model[0].model).toBe("test-model");
  expect(report.totals).toMatchObject({ calls: 2, errors: 1, cost_usd: 0.00005, unpriced_calls: 1, input_tokens: 10 });
  const recent = await app.request("/api/usage/calls?prompt=summarize&status=ok", { headers });
  expect(await recent.json()).toMatchObject([{ id: result.call_ids[0], source: "dashboard", cache_read_tokens: 2 }]);
  const detail = await app.request("/api/usage/calls/" + result.call_ids[0], { headers });
  expect(await detail.json()).toMatchObject({ pricing: { source: "manual", cache_read: 1 } });
  expect((await post("/api/auth/logout", {}, headers)).status).toBe(204);
  expect((await app.request("/api/auth/me", { headers })).status).toBe(401);
});

function modelRun(model: string, send: ProviderFetch, signal = new AbortController().signal) {
  return runPrompt(database!.db, { ...config.llm, model }, {
    prompt_key: "summarize", provider_id: "openai-compatible", model, variables: { text: "Original text." },
  }, "api", signal, send).pipe(Effect.result);
}

function logFor(model: string) {
  return database!.db.select().from(calls).where(eq(calls.model, model));
}

test.skipIf(!databaseUrl)("honors Retry-After and records each retry before the next request", async () => {
  const model = "recovering-model";
  const seen: string[][] = [];
  const started: number[] = [];
  const send: ProviderFetch = async () => {
    started.push(performance.now());
    seen.push((await logFor(model)).map((row) => row.id));
    if (seen.length === 1) return rejection("rate_limit_exceeded", 429, "1");
    if (seen.length === 2) return rejection("server_is_overloaded", 503);
    return output();
  };
  const app = createApp(database!.db, { ...config, llm: { ...config.llm, model } }, send);
  const response = await app.request("/api/runs", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + accessKey },
    body: JSON.stringify({
      prompt_key: "summarize", provider_id: "openai-compatible", model, variables: { text: "Original text." },
    }),
  });
  expect(response.status).toBe(200);
  const result = runResult.parse(await response.json());
  expect(result.call_ids).toHaveLength(3);
  expect(started[1] - started[0]).toBeGreaterThanOrEqual(990);
  expect(seen.map((ids) => ids.length)).toEqual([0, 1, 2]);
  const rows = new Map((await logFor(model)).map((row) => [row.id, row]));
  expect(result.call_ids.map((id) => rows.get(id)?.status)).toEqual(["error", "error", "ok"]);
  expect(rows.get(result.call_ids[0])?.cost_usd).toBeNull();
  expect(result.cost_usd).toBe(0.00005);
});

test.skipIf(!databaseUrl)("limits retries to two and declines a wait outside the deadline", async () => {
  const persistent = await Effect.runPromise(modelRun("overloaded-model", async () =>
    rejection("server_is_overloaded", 503)));
  expect(persistent).toMatchObject({ _tag: "Failure", failure: { _tag: "RetryableRejection" } });
  expect(await logFor("overloaded-model")).toHaveLength(3);

  const delayed = await Effect.runPromise(modelRun("delayed-model", async () =>
    rejection("slow_down", 429, new Date(Date.now() + 120_000).toUTCString())));
  expect(delayed).toMatchObject({ _tag: "Failure", failure: { _tag: "RetryableRejection" } });
  expect(await logFor("delayed-model")).toHaveLength(1);
});

test.skipIf(!databaseUrl)("does not retry quota, ambiguous HTTP failures, or transport errors", async () => {
  const failures: { model: string; send: ProviderFetch; tag: string }[] = [
    { model: "over-quota", send: async () => rejection("insufficient_quota", 429), tag: "ProviderRejected" },
    { model: "gateway", send: async () => new Response(null, { status: 503 }), tag: "ProviderRejected" },
    { model: "broken-response", send: async () => new Response("{"), tag: "InvalidProviderResponse" },
    { model: "disconnected", send: async () => { throw new Error("socket closed"); }, tag: "ProviderTransportError" },
  ];
  for (const { model, send, tag } of failures) {
    const result = await Effect.runPromise(modelRun(model, send));
    expect(result).toMatchObject({ _tag: "Failure", failure: { _tag: tag } });
    expect(await logFor(model)).toHaveLength(1);
  }
});

test.skipIf(!databaseUrl)("times out while reading the provider body and records it without retry", async () => {
  let dispatched = 0;
  let aborted = false;
  const send: ProviderFetch = async (_url, init) => {
    dispatched++;
    const signal = init.signal!;
    return new Response(new ReadableStream({
      start(stream) {
        stream.enqueue(new TextEncoder().encode("{"));
        signal.addEventListener("abort", () => {
          aborted = true;
          stream.error(signal.reason);
        }, { once: true });
      },
    }));
  };
  const program = Effect.gen(function* () {
    const run = yield* Effect.forkChild(modelRun("timed-out-model", send));
    yield* TestClock.adjust("90 seconds");
    return yield* Fiber.join(run);
  });
  const result = await Effect.runPromise(program.pipe(Effect.provide(TestClock.layer())));
  expect(result).toMatchObject({ _tag: "Failure", failure: { _tag: "ProviderTimedOut" } });
  expect(dispatched).toBe(1);
  expect(aborted).toBe(true);
  expect(await logFor("timed-out-model")).toMatchObject([
    { status: "error", error: "The model provider timed out.", cost_usd: null },
  ]);
});

test.skipIf(!databaseUrl)("a disconnect lets the dispatched attempt finish but stops retry", async () => {
  const caller = new AbortController();
  let dispatched = 0;
  const send: ProviderFetch = async (_url, init) => {
    dispatched++;
    caller.abort();
    expect(init.signal?.aborted).toBe(false);
    return rejection("rate_limit_exceeded", 429);
  };
  const result = await Effect.runPromise(modelRun("stopped-model", send, caller.signal));
  expect(result).toMatchObject({ _tag: "Failure", failure: { _tag: "RunStopped" } });
  expect(dispatched).toBe(1);
  expect(await logFor("stopped-model")).toMatchObject([{ status: "error" }]);
});
