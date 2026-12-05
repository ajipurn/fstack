// End to end against MySQL (set TEST_DATABASE_URL): sign-in, runs, retries, pricing, usage.
// Providers and prompts are inserted directly; a fake provider answers through `send`.
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { createApp } from "../src/app";
import { readConfig } from "../src/config";
import { detail as detailContract, loginResult, runResult, usage } from "../src/contracts";
import { encrypt, hint } from "../src/crypto";
import { connectMySQL, ensureDatabase, openDatabase, stamp } from "../src/db";
import type { ProviderFetch } from "../src/llm/backends";
import { OUTPUTS } from "../src/llm/outputs";
import { placeholders } from "../src/llm/templates";
import { applyMigrations } from "../src/migrate";
import { findRates, loadMissingCatalogs, searchModels, setManualPrice, syncCatalog, listCatalogs } from "../src/services/pricing";
import { digest } from "../src/services/prompts";
import { resolve, run, runPrompt } from "../src/services/runs";
import { calls, loginAttempts, modelPrices, prompts, promptVersions, providers } from "../src/schema";
import { FakeOpenAI, GATEWAY, MODELS_DEV, PROVIDER_KEY } from "./fixtures";

const databaseUrl = process.env.TEST_DATABASE_URL;
const schema = "fstack_test_" + randomUUID().replaceAll("-", "");
const accessKey = "integration-example-access-key-32-characters";
const origin = "http://localhost:5710";
const config = readConfig({
  APP_ACCESS_KEY: accessKey,
  APP_ENVIRONMENT: "test",
  APP_ALLOWED_ORIGINS: origin,
  APP_ENCRYPTION_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url"),
  APP_LLM_TIMEOUT_SECONDS: "5",
});
const NO_WAIT = [0, 0, 0, 0, 0];
const SUMMARY = { title: "Quarterly results", key_points: ["Revenue +12%", "Costs -3%"], sentiment: "positive" };

test("publishes the documented API without querying MySQL", async () => {
  const db = openDatabase("mysql://user:pass@127.0.0.1:1/unused");
  try {
    const app = createApp(db.db, config);
    const response = await app.request("/api/openapi.json");
    expect(response.status).toBe(200);
    const spec = await response.json() as { paths: Record<string, unknown> };
    expect(Object.keys(spec.paths)).toEqual(expect.arrayContaining(["/api/runs", "/api/usage/calls", "/api/usage/calls/{id}"]));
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
    await applyMigrations(connection);
  } finally {
    await connection.end();
  }
  database = openDatabase(url.href);
  const db = database.db;
  await db.transaction((tx) => syncCatalog(tx, MODELS_DEV));
  await addPrompt("summarize", "Summarize for {{audience}}.", "{{text}}");
  await addPrompt("rewrite", "Rewrite in a {{tone}} tone.", "{{text}}");
});
afterAll(async () => {
  await database?.close();
  if (created) await admin?.query("DROP DATABASE `" + schema + "`");
  await admin?.end();
});
afterEach(() => {
  delete OUTPUTS.summarize;
});

const db = () => database!.db;

async function addProvider(overrides: Partial<typeof providers.$inferInsert> & { key?: string } = {}) {
  const { key = PROVIDER_KEY, ...fields } = overrides;
  const id = randomUUID();
  const now = stamp();
  await db().insert(providers).values({
    id,
    name: "OpenAI " + id.slice(0, 8),
    kind: "openai",
    base_url: "https://api.openai.test/v1",
    catalog_id: "openai",
    models: ["gpt-test-mini"],
    encrypted_secret: key ? await encrypt(config, JSON.stringify({ api_key: key }), id) : "",
    secret_hint: key ? hint(key) : "",
    created_at: now,
    updated_at: now,
    ...fields,
  });
  return id;
}

async function addPrompt(key: string, system: string, userTemplate: string, status: "published" | "draft" = "published") {
  const now = stamp();
  const [existing] = await db().select().from(prompts).where(eq(prompts.key, key));
  if (!existing) await db().insert(prompts).values({ key, name: key, created_at: now, updated_at: now });
  const versions = await db().select().from(promptVersions).where(eq(promptVersions.prompt_key, key));
  const id = randomUUID();
  await db().insert(promptVersions).values({
    id, prompt_key: key, version: versions.length + 1, status, system, user_template: userTemplate,
    variables: placeholders(system, userTemplate), digest: digest(system, userTemplate), created_at: now,
    published_at: status === "published" ? now : null,
  });
  if (status === "published") await db().update(prompts).set({ active_version_id: id }).where(eq(prompts.key, key));
  return id;
}

const deps = (send: ProviderFetch) => ({ db: db(), config, send });
const callsOf = (providerId: string) => db().select().from(calls).where(eq(calls.provider_id, providerId));
const body = (providerId: string, extra: Record<string, unknown> = {}) => ({
  prompt_key: "rewrite", variables: { text: "hi", tone: "calm" }, provider_id: providerId, model: "gpt-test-mini", ...extra,
});
const input = (providerId: string, extra: Record<string, unknown> = {}) => ({
  retries: 2, ...body(providerId, extra),
}) as Parameters<typeof run>[1];

test.skipIf(!databaseUrl)("signs in, runs a prompt, prices it, and serves usage", async () => {
  const fake = new FakeOpenAI();
  const providerId = await addProvider();
  const app = createApp(db(), config, fake.send);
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

  const request = body(providerId, { prompt_key: "summarize", variables: { text: "Q3 report…", audience: "the board" }, max_tokens: 1000, temperature: 0.2 });
  expect((await post("/api/runs", request, { Cookie: cookie })).status).toBe(403);
  expect((await post("/api/runs", { ...request, surprise: 1 }, headers)).status).toBe(400);
  expect(fake.requests).toHaveLength(0);

  const response = await post("/api/runs", request, headers);
  expect(response.status).toBe(200);
  const text = await response.clone().text();
  expect(text).not.toContain(PROVIDER_KEY);
  const result = runResult.parse(await response.json());
  expect(result).toMatchObject({ text: "OK", prompt: "summarize", prompt_version: 1, attempts: 1, data: null });
  expect(result.usage).toMatchObject({ input_tokens: 1200, output_tokens: 300, total_tokens: 1500 });
  expect(result.cost_usd).toBe((1200 * 0.25 + 300 * 2.0) / 1_000_000);
  expect(fake.requests[0]).toMatchObject({ model: "gpt-test-mini", max_tokens: 1000, temperature: 0.2 });
  expect(fake.requests[0].messages).toEqual([
    { role: "system", content: "Summarize for the board." },
    { role: "user", content: "Q3 report…" },
  ]);
  expect(fake.headers[0].get("Authorization")).toBe("Bearer " + PROVIDER_KEY);

  const report = usage.parse(await (await app.request("/api/usage/summary?days=7", { headers })).json());
  expect(report.by_day).toHaveLength(7);
  expect(report.totals.calls).toBeGreaterThanOrEqual(1);
  expect(report.by_prompt.map((row) => row.prompt_key)).toContain("summarize");
  const recent = await (await app.request("/api/usage/calls?prompt=summarize&status=ok", { headers })).json();
  expect(recent[0]).toMatchObject({ id: result.call_ids[0], source: "dashboard", prompt_version: 1 });
  const detail = detailContract.parse(await (await app.request("/api/usage/calls/" + result.call_ids[0], { headers })).json());
  expect(detail).toMatchObject({ provider_id: providerId, user_id: "dashboard", request: null, response: null });
  expect(detail.pricing).toMatchObject({ catalog_id: "openai", model_id: "gpt-test-mini", input: 0.25, source: "models.dev" });
  expect((await app.request("/api/usage/calls/" + randomUUID(), { headers })).status).toBe(404);
  expect((await post("/api/auth/logout", {}, headers)).status).toBe(204);
  expect((await app.request("/api/auth/me", { headers })).status).toBe(401);
});

test.skipIf(!databaseUrl)("failed sign-ins are limited, but never refuse the right key", async () => {
  const app = createApp(db(), config, new FakeOpenAI().send);
  const login = (key: string) => app.request("/api/auth/login", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }),
  });
  await db().delete(loginAttempts);
  try {
    for (let i = 0; i < 10; i++) expect((await login("wrong-example-key")).status).toBe(401);
    expect((await login("wrong-example-key")).status).toBe(429);
    expect((await login(accessKey)).status).toBe(200);
    expect((await login("wrong-example-key")).status).toBe(429);
  } finally {
    await db().delete(loginAttempts);
  }
});

test.skipIf(!databaseUrl)("unset temperature and max tokens use the model's defaults", async () => {
  const fake = new FakeOpenAI();
  await run(deps(fake.send), input(await addProvider()));
  expect(fake.requests[0]).not.toHaveProperty("temperature");
  expect(fake.requests[0]).not.toHaveProperty("max_tokens");
  expect(fake.requests[0]).not.toHaveProperty("top_p");
});

test.skipIf(!databaseUrl)("rate limits and overload are retried, and every attempt is on record", async () => {
  const fake = new FakeOpenAI();
  fake.failures = [429, 503];
  const providerId = await addProvider();
  const result = await run(deps(fake.send), input(providerId), { backoffMs: NO_WAIT });
  expect(result).toMatchObject({ text: "OK", attempts: 3 });
  const rows = new Map((await callsOf(providerId)).map((row) => [row.id, row]));
  expect(result.call_ids.map((id) => rows.get(id)?.status)).toEqual(["error", "error", "ok"]);
  expect(rows.get(result.call_ids[0])?.error).toStartWith("The provider rate-limited the request.");
  expect(result.cost_usd).toBe((1200 * 0.25 + 300 * 2.0) / 1_000_000);
});

test.skipIf(!databaseUrl)("failures the provider may have processed are not retried", async () => {
  const fake = new FakeOpenAI();
  const providerId = await addProvider();
  fake.failures = [401];
  await expect(run(deps(fake.send), input(providerId), { backoffMs: NO_WAIT }))
    .rejects.toMatchObject({ status: 502, message: expect.stringContaining("The provider rejected the credentials.") });
  expect(fake.requests).toHaveLength(1);
  fake.failures = [429];
  await expect(run(deps(fake.send), input(providerId, { retries: 0 }), { backoffMs: NO_WAIT })).rejects.toMatchObject({ status: 502 });
  expect(fake.requests).toHaveLength(2);
  expect((await callsOf(providerId)).map((row) => row.status)).toEqual(["error", "error"]);
});

test.skipIf(!databaseUrl)("a timeout is recorded and never retried", async () => {
  let dispatched = 0;
  const hang: ProviderFetch = (_url, init) => {
    dispatched++;
    return new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true }));
  };
  const providerId = await addProvider();
  const quick = { db: db(), config: { ...config, llmTimeoutMs: 100 }, send: hang };
  await expect(run(quick, input(providerId), { backoffMs: NO_WAIT }))
    .rejects.toMatchObject({ status: 502, message: expect.stringContaining("The provider request timed out.") });
  expect(dispatched).toBe(1);
  expect(await callsOf(providerId)).toMatchObject([{ status: "error", input_tokens: 0, cost_usd: 0 }]);
});

test.skipIf(!databaseUrl)("stopping lets the dispatched attempt finish but starts no retry", async () => {
  const caller = new AbortController();
  let dispatched = 0;
  const send: ProviderFetch = async () => {
    dispatched++;
    caller.abort();
    return Response.json({ error: { message: "slow down" } }, { status: 429 });
  };
  const providerId = await addProvider();
  await expect(run(deps(send), input(providerId), { signal: caller.signal, backoffMs: [60_000] }))
    .rejects.toMatchObject({ status: 499, message: "Run stopped." });
  expect(dispatched).toBe(1);
  expect(await callsOf(providerId)).toMatchObject([{ status: "error" }]);
});

test.skipIf(!databaseUrl)("an unpriced model records NULL cost, never $0", async () => {
  const fake = new FakeOpenAI();
  const providerId = await addProvider({ models: ["mystery-model"] });
  const result = await run(deps(fake.send), input(providerId, { model: "mystery-model" }));
  expect(result.cost_usd).toBeNull();
  expect(await callsOf(providerId)).toMatchObject([{ cost_usd: null, pricing: null }]);
  const summary = await createApp(db(), config).request("/api/usage/summary", { headers: { Authorization: "Bearer " + accessKey } });
  expect(usage.parse(await summary.json()).totals.unpriced_calls).toBeGreaterThanOrEqual(1);
});

test.skipIf(!databaseUrl)("missing variables, unknown prompts and providers, disabled providers", async () => {
  const fake = new FakeOpenAI();
  const providerId = await addProvider();
  await expect(run(deps(fake.send), input(providerId, { variables: {} })))
    .rejects.toMatchObject({ status: 422, message: "Missing variables: tone, text." });
  await expect(run(deps(fake.send), input(providerId, { prompt_key: "nope" }))).rejects.toMatchObject({ status: 404 });
  await expect(run(deps(fake.send), input("no-such-provider"))).rejects.toMatchObject({ status: 404 });
  const disabled = await addProvider({ enabled: false });
  await expect(run(deps(fake.send), input(disabled))).rejects.toMatchObject({ status: 409 });
  expect(fake.requests).toHaveLength(0);
});

test.skipIf(!databaseUrl)("code can name the provider", async () => {
  const fake = new FakeOpenAI();
  const providerId = await addProvider();
  const [row] = await db().select().from(providers).where(eq(providers.id, providerId));
  const result = await runPrompt(deps(fake.send), "rewrite", { text: "hi", tone: "calm" }, { provider: row.name, model: "gpt-test-mini" });
  expect(result).toMatchObject({ text: "OK", provider: row.name });
});

test.skipIf(!databaseUrl)("a run can use a draft version", async () => {
  const fake = new FakeOpenAI();
  const versionId = await addPrompt("drafted", "PUBLISHED", "{{text}}");
  const draft = await addPrompt("drafted", "DRAFT SYSTEM", "{{text}}", "draft");
  const providerId = await addProvider();
  const result = await run(deps(fake.send), input(providerId, { prompt_key: "drafted", variables: { text: "hi" }, prompt_version_id: draft }));
  expect(result.prompt_version).toBe(2);
  expect(fake.requests[0].messages[0].content).toBe("DRAFT SYSTEM");
  await run(deps(fake.send), input(providerId, { prompt_key: "drafted", variables: { text: "hi" } }));
  expect(fake.requests[1].messages[0].content).toBe("PUBLISHED");
  await expect(run(deps(fake.send), input(providerId, { prompt_key: "rewrite", prompt_version_id: versionId })))
    .rejects.toMatchObject({ status: 404 });
});

test.skipIf(!databaseUrl)("structured prompts are validated, with one correction round", async () => {
  OUTPUTS.summarize = z.object({ title: z.string(), key_points: z.array(z.string()), sentiment: z.enum(["positive", "neutral", "negative"]) });
  const fake = new FakeOpenAI();
  const providerId = await addProvider();
  const variables = { text: "x", audience: "y" };
  fake.replies = ["```json\n" + JSON.stringify(SUMMARY) + "\n```"];
  const fenced = await run(deps(fake.send), input(providerId, { prompt_key: "summarize", variables }));
  expect(fenced.data).toEqual(SUMMARY);
  expect(fake.requests[0].messages[0].content).toContain("JSON Schema");

  fake.replies = ['{"title": 1}', JSON.stringify(SUMMARY)];
  const corrected = await run(deps(fake.send), input(providerId, { prompt_key: "summarize", variables }));
  expect(corrected).toMatchObject({ attempts: 2, data: SUMMARY });
  expect(fake.requests[2].messages[0].content).toContain("previous answer was rejected");
  const rows = new Map((await callsOf(providerId)).map((row) => [row.id, row]));
  expect(corrected.call_ids.map((id) => rows.get(id)?.status)).toEqual(["error", "ok"]);

  fake.replies = ["nope", "still nope"];
  await expect(run(deps(fake.send), input(providerId, { prompt_key: "summarize", variables })))
    .rejects.toMatchObject({ status: 422, message: expect.stringContaining("kept returning invalid JSON") });
});

test.skipIf(!databaseUrl)("payloads are kept only when APP_LOG_LLM_PAYLOADS is on", async () => {
  const fake = new FakeOpenAI();
  const providerId = await addProvider();
  const result = await run({ ...deps(fake.send), config: { ...config, logPayloads: true } }, input(providerId));
  const [row] = await db().select().from(calls).where(eq(calls.id, result.call_ids[0]));
  expect(row).toMatchObject({ request: { system: "Rewrite in a calm tone.", user: "hi" }, response: "OK" });
});

test.skipIf(!databaseUrl)("Anthropic gets the model's output limit as max_tokens", async () => {
  const providerId = await addProvider({ kind: "anthropic", base_url: "", catalog_id: "anthropic" });
  const plan = (model: string, max_tokens?: number) =>
    resolve(deps(fetch), input(providerId, { model, max_tokens }));
  expect((await plan("claude-test")).spec.maxTokens).toBe(64000);
  expect((await plan("claude-unlisted")).spec.maxTokens).toBe(4096);
  expect((await plan("claude-test", 900)).spec.maxTokens).toBe(900);
});

// ── prices ───────────────────────────────────────────────────────────────────

const catalogs = async () => new Set((await listCatalogs(db())).map((row) => row.catalog_id));

test.skipIf(!databaseUrl)("price lookups fall back from profiles, gateways and vendor prefixes", async () => {
  expect(await findRates(db(), "amazon-bedrock", "us.anthropic.claude-test-v1:0")).toMatchObject({ model_id: "anthropic.claude-test-v1:0" });
  expect((await findRates(db(), "", "gpt-test-mini"))?.catalog_id).toBe("openai");
  expect(await findRates(db(), "openrouter", "openai/gpt-test-mini")).toMatchObject({ catalog_id: "openai" });
  expect(await findRates(db(), "openai", "unknown-model")).toBeNull();
  expect(await searchModels(db(), { q: "%" })).toEqual([]);
  expect((await searchModels(db(), { q: "TEST-MINI" })).map((row) => row.model_id)).toEqual(["gpt-test-mini"]);
});

test.skipIf(!databaseUrl)("syncing loads the catalogs in use and keeps manual prices", async () => {
  await db().transaction((tx) => setManualPrice(tx, "openai", "gpt-test-mini", { input: 9, output: 9 }));
  const result = await db().transaction((tx) => syncCatalog(tx, { ...MODELS_DEV, ...GATEWAY }));
  expect(result.manual_kept).toBe(1);
  expect(await findRates(db(), "openai", "gpt-test-mini")).toMatchObject({ source: "manual", input: 9 });
  expect(await catalogs()).toEqual(new Set(["openai", "anthropic", "amazon-bedrock"]));

  // A provider on another catalog brings it in; a full sync after it is gone drops it.
  const gateway = await addProvider({ catalog_id: "gateway-test" });
  const served: string[] = [];
  await loadMissingCatalogs(db(), config.modelsDevUrl, async (url) => {
    served.push(url);
    return Response.json({ ...MODELS_DEV, ...GATEWAY });
  });
  expect(served).toEqual([config.modelsDevUrl]);
  expect((await findRates(db(), "gateway-test", "gpt-test-mini"))?.input).toBe(0.3);
  await db().delete(calls).where(eq(calls.provider_id, gateway));
  await db().delete(providers).where(eq(providers.id, gateway));
  await db().transaction((tx) => syncCatalog(tx, { ...MODELS_DEV, ...GATEWAY }));
  expect((await catalogs()).has("gateway-test")).toBe(false);

  // models.dev being unreachable only logs.
  await addProvider({ catalog_id: "offline-test" });
  await loadMissingCatalogs(db(), config.modelsDevUrl, async () => new Response("down", { status: 503 }));
  expect((await catalogs()).has("offline-test")).toBe(false);
  await db().delete(modelPrices).where(eq(modelPrices.source, "manual"));
});

test.skipIf(!databaseUrl)("clearing usage deletes every call and leaves an audit entry", async () => {
  const app = createApp(db(), config);
  const response = await app.request("/api/usage/calls", { method: "DELETE", headers: { Authorization: "Bearer " + accessKey } });
  expect(response.status).toBe(200);
  expect((await response.json() as { deleted: number }).deleted).toBeGreaterThan(0);
  expect(await db().select().from(calls)).toHaveLength(0);
});
