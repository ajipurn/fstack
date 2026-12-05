// Configure → Providers and Models against MySQL (set TEST_DATABASE_URL), with fake endpoints
// answering through `send`. The contract and key-file checks at the top need no database.
import { afterEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createApp } from "../src/app";
import { modelsResponse, probeResult, provider, providerWrite, type Provider } from "../src/contracts";
import { parseKey, writeLocalKey } from "../src/crypto";
import { openDatabase } from "../src/db";
import type { ProviderFetch } from "../src/llm/backends";
import { recent } from "../src/services/audit";
import { findRates, listCatalogs } from "../src/services/pricing";
import {
  ACCESS_KEY, client, FakeOpenAI, GATEWAY, MODELS_DEV, MODELS_DEV_URL, PROVIDER_KEY, router, signIn, testConfig,
  useTestDatabase,
} from "./fixtures";

const databaseUrl = process.env.TEST_DATABASE_URL;
const it = test.skipIf(!databaseUrl);
const config = testConfig();
const db = useTestDatabase(databaseUrl);

const ACCOUNT = "0123456789abcdef0123456789abcdef";
const WORKERS_AI = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/v1`;
const CF_TOKEN = "cf-token-0123456789abcdef";
const FOUNDRY = "https://contoso-ai.openai.azure.com/openai/v1";
const FOUNDRY_CLAUDE = "https://contoso-ai.services.ai.azure.com/anthropic";
const AZURE_KEY = "azure-key-0123456789abcdef";

// ── the request contract (no database) ──────────────────────────────────────

test("provider bodies are normalised and checked per kind", () => {
  const base = { name: "OpenAI", kind: "openai" };
  expect(providerWrite.parse({ ...base, base_url: "https://api.openai.com/v1/", models: [" a ", "a", "", "b"] }))
    .toMatchObject({ base_url: "https://api.openai.com/v1", models: ["a", "b"], protocol: "chat", enabled: true });
  const issue = (body: Record<string, unknown>) => providerWrite.safeParse(body).error?.issues[0]?.message ?? "";
  expect(issue({ ...base, base_url: "https://api.openai.com/v1/chat/completions" })).toContain("API root");
  expect(issue({ ...base, base_url: "https://api.openai.com/v1?x=1" })).toContain("without query");
  expect(issue({ ...base, models: ["m".repeat(201)] })).toContain("at most 200");
  expect(issue({ ...base, surprise: true })).not.toBe("");
  expect(issue({ name: "Bedrock", kind: "bedrock", region: "mars" })).toContain("AWS region");
  // Only "openai" speaks the Responses API.
  expect(providerWrite.parse({ name: "Claude", kind: "anthropic", protocol: "responses" }).protocol).toBe("chat");
  expect(providerWrite.parse({ ...base, protocol: "responses" }).protocol).toBe("responses");
});

test("the Configure API is documented", async () => {
  const unused = openDatabase("mysql://user:pass@127.0.0.1:1/unused");
  try {
    const spec = await (await createApp(unused.db, config).request("/api/openapi.json")).json() as { paths: Record<string, unknown> };
    expect(Object.keys(spec.paths)).toEqual(expect.arrayContaining([
      "/api/providers", "/api/providers/{id}", "/api/providers/probe", "/api/models", "/api/models/sync",
      "/api/models/manual", "/api/settings",
    ]));
  } finally {
    await unused.close();
  }
});

// ── credentials at rest (no database) ─────────────────────────────────────

test.skipIf(process.platform === "win32")("the development key file is private from the start and never replaced", () => {
  const dir = mkdtempSync(join(tmpdir(), "fstack-key-"));
  const path = join(dir, ".data", "encryption.key");
  // With nothing masked, the modes come from the code alone.
  const umask = process.umask(0);
  try {
    writeLocalKey(path);
    expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const key = readFileSync(path, "utf8");
    expect(parseKey(key)).toHaveLength(32);
    // Another process got there first: its key stays.
    writeLocalKey(path);
    expect(readFileSync(path, "utf8")).toBe(key);
  } finally {
    process.umask(umask);
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── against MySQL ───────────────────────────────────────────────────────────

/** What models.dev answers; null = it's down. */
let prices: Record<string, unknown> | null = MODELS_DEV;
afterEach(() => {
  prices = MODELS_DEV;
});

/** The app with fake endpoints; `seen` lists every outbound request in order. */
function api(endpoints: [string, ProviderFetch][] = []) {
  const fake = new FakeOpenAI();
  const seen: { url: string; init: RequestInit }[] = [];
  const send = router([
    [MODELS_DEV_URL, async () => (prices ? Response.json(prices) : new Response("unavailable", { status: 503 }))],
    ...endpoints,
    ["https://api.openai.test/", fake.send],
  ], seen);
  const app = createApp(db(), config, send);
  const call = client(app, { Authorization: "Bearer " + ACCESS_KEY });
  const outbound = () => seen.filter((request) => request.url !== MODELS_DEV_URL);
  return { app, call, fake, outbound };
}

type Call = ReturnType<typeof api>["call"];

async function addProvider(call: Call, overrides: Record<string, unknown> = {}): Promise<Provider> {
  const response = await call("POST", "/api/providers", {
    name: "OpenAI " + randomUUID().slice(0, 8),
    kind: "openai",
    base_url: "https://api.openai.test/v1",
    models: ["gpt-test-mini"],
    api_key: PROVIDER_KEY,
    catalog_id: "openai",
    ...overrides,
  });
  expect(response.status, await response.clone().text()).toBe(201);
  return provider.parse(await response.json());
}

const probe = async (call: Call, body: Record<string, unknown>) => {
  const response = await call("POST", "/api/providers/probe", body);
  expect(response.status, await response.clone().text()).toBe(200);
  return probeResult.parse(await response.json());
};
const listed = async (call: Call) => provider.array().parse(await (await call("GET", "/api/providers")).json());
const catalogs = async () => new Set((await listCatalogs(db())).map((row) => row.catalog_id));
const headerOf = (request: { init: RequestInit }, name: string) => new Headers(request.init.headers).get(name);

it("a connection test loads and caches the model list without spending tokens", async () => {
  const { call, fake, outbound } = api();
  const created = await addProvider(call, { models: [] });
  expect(JSON.stringify(created)).not.toContain(PROVIDER_KEY);
  expect(created).toMatchObject({ secret_configured: true, secret_hint: "sk-••••cdef", revision: 1, last_test_ok: null });

  const result = await probe(call, { provider_id: created.id, name: created.name, kind: "openai", base_url: created.base_url });
  // Sorted, embeddings dropped, and no completion was spent on it.
  expect(result).toMatchObject({ ok: true, models: ["gpt-test-large", "gpt-test-mini"] });
  expect(result.message).toMatch(/^Connected · 2 models · \d+ ms$/);
  expect(fake.requests).toHaveLength(0);
  expect(headerOf(outbound()[0], "authorization")).toBe("Bearer " + PROVIDER_KEY);

  const saved = (await listed(call)).find((row) => row.id === created.id)!;
  expect(saved).toMatchObject({ models: result.models, last_test_ok: true, last_test_message: result.message });
  // Refreshing the list isn't an edit: an editor opened before can still save.
  expect(saved.revision).toBe(created.revision);
  expect(saved.updated_at).toBe(created.updated_at);
});

it("a draft provider lists its models before it is saved", async () => {
  const { call } = api();
  const result = await probe(call, { name: "Draft", kind: "openai", base_url: "https://api.openai.test/v1", api_key: "sk-test-abcdef123456" });
  expect(result.ok).toBe(true);
  expect(result.message).toContain("2 models");
});

it("editing needs the revision you loaded, and names stay unique", async () => {
  const { call } = api();
  const created = await addProvider(call);
  const edit = { name: created.name, kind: "openai", base_url: created.base_url, models: ["gpt-test-mini"], catalog_id: "openai" };
  const renamed = await call("PUT", `/api/providers/${created.id}`, { ...edit, name: created.name + " renamed", revision: 1 });
  expect(renamed.status).toBe(200);
  // A rename keeps the key and doesn't make the last test stale.
  expect(provider.parse(await renamed.json())).toMatchObject({ revision: 2, secret_configured: true, secret_hint: "sk-••••cdef" });
  const stale = await call("PUT", `/api/providers/${created.id}`, { ...edit, revision: 1 });
  expect(stale.status).toBe(409);
  expect(await stale.text()).toContain("Someone else changed this provider");

  const other = await addProvider(call);
  expect((await call("POST", "/api/providers", { ...edit, name: other.name })).status).toBe(409);
  const taken = await call("PUT", `/api/providers/${created.id}`, { ...edit, name: other.name, revision: 2 });
  expect(taken.status).toBe(409);
  expect(await taken.text()).toContain("already exists");
  expect((await call("PUT", `/api/providers/${randomUUID()}`, { ...edit, revision: 1 })).status).toBe(404);
});

it("a stored key only goes to the endpoint it was saved for", async () => {
  const { call, outbound } = api();
  const created = await addProvider(call);
  const elsewhere = { provider_id: created.id, name: "x", kind: "openai", base_url: "https://elsewhere.example/v1", models: ["m"] };
  const refused = await call("POST", "/api/providers/probe", elsewhere);
  expect(refused.status).toBe(422);
  expect(await refused.text()).toContain("Re-enter the API key");
  expect(outbound()).toHaveLength(0);
  // Another kind at the same URL is just as foreign.
  expect((await call("POST", "/api/providers/probe", { ...elsewhere, kind: "anthropic", base_url: created.base_url })).status).toBe(422);

  const same = await probe(call, { ...elsewhere, base_url: created.base_url });
  expect(same.ok).toBe(true);
  expect(headerOf(outbound()[0], "authorization")).toBe("Bearer " + PROVIDER_KEY);
});

it("moving a provider needs the key again, and makes its last test stale", async () => {
  const { call } = api();
  const created = await addProvider(call);
  await probe(call, { provider_id: created.id, name: created.name, kind: "openai", base_url: created.base_url });
  const body = { name: created.name, kind: "openai", models: ["gpt-test-mini"], base_url: "https://elsewhere.example/v1", revision: 1 };
  const refused = await call("PUT", `/api/providers/${created.id}`, body);
  expect(refused.status).toBe(422);
  const moved = await call("PUT", `/api/providers/${created.id}`, { ...body, api_key: "sk-new-key-0987654321" });
  expect(moved.status).toBe(200);
  expect(provider.parse(await moved.json())).toMatchObject({
    base_url: "https://elsewhere.example/v1", revision: 2, secret_hint: "sk-••••4321", last_test_ok: null, last_tested_at: null,
  });
});

it("removing a provider keeps an audit trail", async () => {
  const { call } = api();
  const created = await addProvider(call);
  await probe(call, { provider_id: created.id, name: created.name, kind: "openai", base_url: created.base_url });
  expect((await call("DELETE", `/api/providers/${created.id}`)).status).toBe(204);
  expect((await call("DELETE", `/api/providers/${created.id}`)).status).toBe(404);
  expect((await listed(call)).some((row) => row.id === created.id)).toBe(false);
  const events = await recent(db(), created.id);
  expect(events.map((event) => event.action).sort()).toEqual(["provider.created", "provider.deleted", "provider.tested"]);
  expect(events.every((event) => event.actor === "api")).toBe(true);
});

it("Bedrock takes both AWS keys or neither, and always speaks chat", async () => {
  const { call } = api();
  const bedrock = { name: "Bedrock " + randomUUID().slice(0, 8), kind: "bedrock", region: "us-east-1", protocol: "responses" };
  const half = await call("POST", "/api/providers", { ...bedrock, aws_access_key_id: "AKIAEXAMPLEKEY123456" });
  expect(half.status).toBe(422);
  expect(await half.text()).toContain("Enter both the AWS access key id and secret.");
  expect((await call("POST", "/api/providers", { ...bedrock, region: "" })).status).toBe(400);
  const created = await addProvider(call, {
    ...bedrock, api_key: "", aws_access_key_id: "AKIAEXAMPLEKEY123456", aws_secret_access_key: "secret/EXAMPLE/0123456789",
  });
  expect(created).toMatchObject({ protocol: "chat", secret_configured: true, secret_hint: "AKI••••3456", catalog_id: "openai" });
  // No keys at all: the AWS default credential chain.
  expect(await addProvider(call, { ...bedrock, name: bedrock.name + " chain", api_key: "", catalog_id: "" }))
    .toMatchObject({ secret_configured: false, catalog_id: "amazon-bedrock" });
});

it("a provider without a key never reaches Anthropic or Gemini", async () => {
  const { call, outbound } = api();
  for (const kind of ["anthropic", "google"]) {
    const result = await probe(call, { name: kind, kind });
    expect(result.ok).toBe(false);
    expect(result.message).toContain("Enter an API key");
  }
  expect(outbound()).toHaveLength(0);
});

// ── Cloudflare Workers AI ───────────────────────────────────────────────────

/** The account's model search: a full page of 50, then a short one. */
const catalogPage: ProviderFetch = async (url) => {
  const page = new URL(url).searchParams.get("page");
  const result = page === "1"
    ? [{ name: "@cf/meta/llama-test", task: { name: "Text Generation" } },
      ...Array.from({ length: 49 }, (_, i) => ({ name: `@cf/baai/bge-test-${i}`, task: { name: "Text Embeddings" } }))]
    : page === "2" ? [{ name: "@cf/qwen/qwen-test", task: { name: "Text-Generation" } }] : [];
  return Response.json({ success: true, errors: [], result });
};

it("Workers AI lists the text models of the account's catalog", async () => {
  const { call, outbound } = api([["https://api.cloudflare.com/", catalogPage]]);
  const result = await probe(call, { name: "Workers AI", kind: "openai", base_url: WORKERS_AI, api_key: CF_TOKEN });
  expect(result).toMatchObject({ ok: true, models: ["@cf/meta/llama-test", "@cf/qwen/qwen-test"] });
  // Same host and account as the runs, and the page after a short one is never asked for.
  expect(outbound().map((request) => request.url.split("?")[0]))
    .toEqual(Array(2).fill(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/models/search`));
  expect(outbound().every((request) => headerOf(request, "authorization") === "Bearer " + CF_TOKEN)).toBe(true);
});

it("Workers AI errors are shown without the token", async () => {
  const refused: ProviderFetch = async () =>
    Response.json({ success: false, errors: [{ code: 10000, message: "Authentication error" }], result: null }, { status: 401 });
  const { call } = api([["https://api.cloudflare.com/", refused]]);
  const body = { name: "Workers AI", kind: "openai", base_url: WORKERS_AI, api_key: CF_TOKEN };
  const result = await probe(call, body);
  expect(result.ok).toBe(false);
  expect(result.message).toStartWith("The provider rejected the credentials.");
  expect(result.message).toContain("401: Authentication error");
  expect(result.message).not.toContain(CF_TOKEN);
  const keyless = await probe(call, { ...body, api_key: "" });
  expect(keyless.ok).toBe(false);
  expect(keyless.message).toContain("Enter an API key");
});

it("Workers AI needs the account's URL", async () => {
  const { call } = api();
  for (const url of ["https://api.cloudflare.com/client/v4/accounts//ai/v1", "https://api.cloudflare.com"]) {
    const response = await call("POST", "/api/providers", { name: "Workers AI", kind: "openai", api_key: CF_TOKEN, base_url: url });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("account id");
  }
});

it("Workers AI prices from its own catalog by default", async () => {
  prices = {
    ...MODELS_DEV,
    "cloudflare-workers-ai": { id: "cloudflare-workers-ai", models: { "@cf/meta/llama-test": { id: "@cf/meta/llama-test", cost: { input: 0.3, output: 0.6 } } } },
  };
  const { call } = api();
  const created = await addProvider(call, { name: "Workers AI " + randomUUID().slice(0, 8), base_url: WORKERS_AI, catalog_id: "", api_key: CF_TOKEN });
  expect(created.catalog_id).toBe("cloudflare-workers-ai");
  expect((await findRates(db(), "cloudflare-workers-ai", "@cf/meta/llama-test"))?.input).toBe(0.3);
});

// ── Microsoft Foundry ───────────────────────────────────────────────────────

/** The resource's catalog: what it could deploy, not its deployments. */
const baseModels: ProviderFetch = async () => Response.json({ object: "list", data: [{ id: "gpt-4o-base" }] });

it("Foundry keeps the typed deployments once the key works", async () => {
  const { call, outbound } = api([["https://contoso-ai.", baseModels]]);
  const body = { name: "Foundry", kind: "openai", base_url: FOUNDRY, api_key: AZURE_KEY, models: ["gpt-5.4-mini", "DeepSeek-V3.1"] };
  const result = await probe(call, body);
  expect(result).toMatchObject({ ok: true, models: ["DeepSeek-V3.1", "gpt-5.4-mini"] });
  expect(result.message).toContain("2 deployments");
  expect(outbound().map((request) => request.url)).toEqual([`${FOUNDRY}/models`]);
  expect(headerOf(outbound()[0], "api-key")).toBe(AZURE_KEY);

  const none = await probe(call, { ...body, models: [] });
  expect(none).toMatchObject({ ok: true, models: [] });
  expect(none.message).toContain("no deployments entered");
});

it("Claude in Foundry checks the key on its own resource", async () => {
  const { call, outbound } = api([["https://contoso-ai.", baseModels]]);
  const result = await probe(call, {
    name: "Claude on Foundry", kind: "anthropic", base_url: FOUNDRY_CLAUDE, api_key: AZURE_KEY, models: ["claude-sonnet-5-5"],
  });
  expect(result).toMatchObject({ ok: true, models: ["claude-sonnet-5-5"] });
  expect(outbound().map((request) => request.url)).toEqual(["https://contoso-ai.services.ai.azure.com/openai/v1/models"]);
});

it("Foundry errors are shown without the key", async () => {
  const refused: ProviderFetch = async () => Response.json(
    { error: { code: "401", message: `Access denied due to invalid subscription key ${AZURE_KEY}.` } }, { status: 401 });
  const { call } = api([["https://contoso-ai.", refused]]);
  const body = { name: "Foundry", kind: "openai", base_url: FOUNDRY, api_key: AZURE_KEY };
  const result = await probe(call, body);
  expect(result.ok).toBe(false);
  expect(result.message).toStartWith("The provider rejected the credentials.");
  expect(result.message).toContain("Foundry answered 401: Access denied");
  expect(result.message).not.toContain(AZURE_KEY);
  const keyless = await probe(call, { ...body, api_key: "" });
  expect(keyless.message).toContain("Enter an API key");
});

it("Foundry needs its documented URLs", async () => {
  const { call } = api();
  for (const [kind, url, hint] of [
    ["openai", "https://contoso-ai.openai.azure.com", "openai.azure.com/openai/v1"],
    ["openai", "https://contoso-ai.openai.azure.com/openai/deployments/gpt", "/openai/v1"],
    ["openai", "https://contoso-ai.cognitiveservices.azure.com/openai/v1", "/openai/v1"],
    ["anthropic", "https://contoso-ai.services.ai.azure.com/anthropic/v1", "/anthropic"],
    ["anthropic", "https://contoso-ai.openai.azure.com/anthropic", "/anthropic"],
  ]) {
    const response = await call("POST", "/api/providers", { name: "Foundry", kind, base_url: url, api_key: AZURE_KEY });
    expect(response.status, url).toBe(400);
    expect(await response.text(), url).toContain(hint);
  }
  const services = "https://contoso-ai.services.ai.azure.com/openai/v1";
  const created = await addProvider(call, { name: "Foundry " + randomUUID().slice(0, 8), base_url: services, catalog_id: "" });
  expect(created).toMatchObject({ base_url: services, catalog_id: "azure" });
});

// ── prices ──────────────────────────────────────────────────────────────────

it("saving a provider loads its catalog, and a full sync drops it once unused", async () => {
  prices = { ...MODELS_DEV, ...GATEWAY };
  const { call } = api();
  const gateway = await addProvider(call, { name: "Gateway " + randomUUID().slice(0, 8), catalog_id: "gateway-test" });
  expect(await catalogs()).toContain("gateway-test");
  expect((await findRates(db(), "gateway-test", "gpt-test-mini"))?.input).toBe(0.3);

  expect((await call("DELETE", `/api/providers/${gateway.id}`)).status).toBe(204);
  const synced = await call("POST", "/api/models/sync");
  expect(synced.status).toBe(200);
  expect(await catalogs()).not.toContain("gateway-test");
  expect(await catalogs()).toContain("openai");
  expect((await recent(db(), "models.dev")).map((event) => event.action)).toContain("prices.synced");
});

it("a provider saves when prices can't be downloaded", async () => {
  prices = null;
  const { call } = api();
  await addProvider(call, { name: "Offline " + randomUUID().slice(0, 8), catalog_id: "offline-test" });
  expect(await catalogs()).not.toContain("offline-test");
  const sync = await call("POST", "/api/models/sync");
  expect(sync.status).toBe(502);
  expect(await sync.text()).toContain("Could not download prices");
});

it("a price set by hand survives a sync and shows in the search", async () => {
  const { call } = api();
  const set = await call("PUT", "/api/models/manual", { catalog_id: "openai", model_id: "gpt-test-mini", input: 9, output: 9 });
  expect(set.status).toBe(200);
  expect(await set.json()).toEqual([expect.objectContaining({ catalog_id: "openai", model_id: "gpt-test-mini", source: "manual", input: 9 })]);

  const synced = await (await call("POST", "/api/models/sync")).json() as { manual_kept: number };
  expect(synced.manual_kept).toBeGreaterThanOrEqual(1);
  expect(await findRates(db(), "openai", "gpt-test-mini")).toMatchObject({ source: "manual", input: 9 });

  const search = modelsResponse.parse(await (await call("GET", "/api/models?catalog=openai&q=MINI")).json());
  expect(search.models.map((row) => [row.model_id, row.source])).toEqual([["gpt-test-mini", "manual"]]);
  expect(search.summary.models).toBeGreaterThan(0);
  expect(search.catalogs.map((row) => row.catalog_id)).toContain("openai");
  // `%` and `_` are searched for, not wildcards.
  expect(modelsResponse.parse(await (await call("GET", "/api/models?q=%25")).json()).models).toEqual([]);
  expect((await call("GET", "/api/models?limit=501")).status).toBe(400);
});

it("Configure needs a session, and writes need its CSRF token", async () => {
  const { app } = api();
  expect((await app.request("/api/providers")).status).toBe(401);
  expect((await app.request("/api/models")).status).toBe(401);
  const { Cookie } = await signIn(app);
  const noCsrf = await app.request("/api/providers", {
    method: "POST", headers: { Cookie, "Content-Type": "application/json" }, body: JSON.stringify({ name: "x", kind: "openai" }),
  });
  expect(noCsrf.status).toBe(403);
  expect((await app.request("/api/models/sync", { method: "POST", headers: { Cookie } })).status).toBe(403);
});
