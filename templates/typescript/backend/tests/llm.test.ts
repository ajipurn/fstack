// Provider backends, error handling, templates and pricing math: no database needed.
import { afterEach, expect, test } from "bun:test";
import { z } from "zod";
import { complete, defaultCatalog, listModels, normalizeUsage, type ModelSpec, type ProviderFetch } from "../src/llm/backends";
import { classify, ProviderFailure, publicMessage, retryable, scrub } from "../src/llm/errors";
import { extractJson, OutputInvalid, parse } from "../src/llm/outputs";
import { checkTemplate, missing, placeholders, render } from "../src/llm/templates";
import type { Rates } from "../src/schema";
import { catalogRows, costUsd } from "../src/services/pricing";
import { FakeOpenAI, PROVIDER_KEY, rates } from "./fixtures";

const spec = (overrides: Partial<ModelSpec>): ModelSpec => ({
  kind: "openai", protocol: "chat", model: "gpt-test-mini", baseUrl: "https://api.openai.test/v1", region: "",
  secret: { api_key: PROVIDER_KEY }, temperature: null, maxTokens: null, timeoutMs: 5000, ...overrides,
});
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const WORKERS_AI = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/v1`;

const statusError = (status: number, message = "failed", extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), { status, ...extra });

test("scrub removes secrets, bearer tokens, assigned keys and key-like strings", () => {
  const text = `oops   Bearer abc.def api_key=supersecret token: xyz123 sk-proj-ABCDEFGH12345 ${PROVIDER_KEY} AKIAABCDEFGHIJKL`;
  const cleaned = scrub(text, [PROVIDER_KEY]);
  expect(cleaned).not.toContain("abc.def");
  expect(cleaned).not.toContain("supersecret");
  expect(cleaned).not.toContain("xyz123");
  expect(cleaned).not.toContain("sk-proj");
  expect(cleaned).not.toContain(PROVIDER_KEY);
  expect(cleaned).not.toContain("AKIA");
  expect(cleaned.startsWith("oops Bearer [redacted]")).toBe(true);
  expect(scrub("x".repeat(900))).toHaveLength(500);
});

test("only failures the provider never processed are retryable", () => {
  expect(retryable(statusError(429, "Rate limit reached"))).toBe(true);
  expect(retryable(statusError(503, "overloaded"))).toBe(true);
  expect(retryable(statusError(529, "overloaded"))).toBe(true);
  expect(retryable(new ProviderFailure("unavailable", "connection refused"))).toBe(true);
  const timeout = new Error("Request timed out.");
  timeout.name = "APIConnectionTimeoutError";
  expect(retryable(timeout)).toBe(false);
  expect(retryable(new ProviderFailure("timeout", "took too long"))).toBe(false);
  expect(retryable(statusError(429, "You exceeded your current quota", { code: "insufficient_quota" }))).toBe(false);
  expect(retryable(statusError(401, "bad key"))).toBe(false);
  expect(retryable(statusError(400, "bad request"))).toBe(false);
});

test("messages say what happened in the provider's words, never with a secret", () => {
  expect(publicMessage(statusError(401, "Incorrect API key " + PROVIDER_KEY), [PROVIDER_KEY]))
    .toBe("The provider rejected the credentials. Incorrect API key [redacted]");
  expect(publicMessage(statusError(429, "slow down"))).toBe("The provider rate-limited the request. slow down");
  expect(classify(statusError(404, "no such model")).kind).toBe("not_found");
  expect(publicMessage(new ProviderFailure("config", "Enter an API key for this provider.")))
    .toBe("Enter an API key for this provider.");
  expect(publicMessage(new TypeError("boom"))).toBe("TypeError: boom");
});

test("templates use {{variable}} placeholders", () => {
  expect(placeholders("Hi {{ name }}", "{{text}} and {{name}}")).toEqual(["name", "text"]);
  expect(checkTemplate("{{ Name }}")).toContain("Placeholders must look like");
  expect(checkTemplate("{{x")).toContain("Placeholders");
  expect(checkTemplate("fine {{x_1}}")).toBeNull();
  expect(render("{{ a }}-{{b}}-{{c}}", { a: "x", b: { k: 1 } })).toBe('x-{\n  "k": 1\n}-');
  expect(missing(["a", "b"], { a: "" })).toEqual(["b"]);
});

test("structured output reads fenced or embedded JSON and explains what is wrong", () => {
  expect(extractJson("```json\n{\"a\": 1}\n```")).toBe('{"a": 1}');
  expect(extractJson("Here: {\"a\": 1} done")).toBe('{"a": 1}');
  const schema = z.object({ title: z.string() });
  expect(parse(schema, '{"title": "T"}')).toEqual({ title: "T" });
  expect(() => parse(schema, '{"title": 1}')).toThrow(OutputInvalid);
  try {
    parse(schema, '{"title": 1}');
  } catch (error) {
    expect((error as OutputInvalid).feedback).toStartWith("title:");
  }
});

test("usage counts cached input as input for every provider", () => {
  const raw = { input_tokens: 100, output_tokens: 10, cache_read_tokens: 50, cache_write_tokens: 0 };
  expect(normalizeUsage("openai", raw).input_tokens).toBe(100);
  expect(normalizeUsage("google", raw).input_tokens).toBe(100);
  expect(normalizeUsage("anthropic", raw).input_tokens).toBe(150);
  expect(normalizeUsage("bedrock", { ...raw, cache_write_tokens: 25 }).input_tokens).toBe(175);
});

test("cost bills cache tokens and context tiers", () => {
  const mini = rates({});
  const usage = { input_tokens: 1_000_000, output_tokens: 100_000, cache_read_tokens: 400_000, cache_write_tokens: 0 };
  expect(costUsd(mini, usage)).toBeCloseTo(0.6 * 0.25 + 0.4 * 0.025 + 0.1 * 2.0, 10);
  const claude = rates({
    catalog_id: "anthropic", model_id: "claude-test", input: 1, output: 5, cache_read: 0.1, cache_write: 1.25,
    tiers: [{ input: 2.0, output: 10.0, tier: { type: "context", size: 200000 } }],
  });
  const small = { input_tokens: 100_000, output_tokens: 1000, cache_read_tokens: 0, cache_write_tokens: 0 };
  const big = { ...small, input_tokens: 300_000 };
  expect(costUsd(claude, small)).toBeCloseTo(0.1 * 1.0 + 0.001 * 5.0, 10);
  expect(costUsd(claude, big)).toBeCloseTo(0.3 * 2.0 + 0.001 * 10.0, 10);
  expect(costUsd(null, small)).toBeNull();
  expect(costUsd(rates({ output: null }), small)).toBeNull();
});

test("a context tier's size or rate that isn't a number is ignored, never billed", () => {
  const base = { catalog_id: "anthropic", model_id: "claude-test", input: 1, output: 5, cache_read: 0.1, cache_write: 1.25 };
  const big = { input_tokens: 300_000, output_tokens: 1000, cache_read_tokens: 100_000, cache_write_tokens: 0 };
  const cost = (...tiers: unknown[]) => costUsd(rates({ ...base, tiers: tiers as Rates["tiers"] }), big);
  const sized = { tier: { type: "context", size: 200000 } };
  // 200k uncached + 100k cached input, 1k output: each rate the tier can't give stays the base one.
  for (const input of ["2.0", "x".repeat(10_000), [2], { n: 2 }, -2, Number.NaN, Number.POSITIVE_INFINITY, null, true]) {
    expect(cost({ ...sized, input, output: 10 })).toBeCloseTo(0.2 * 1 + 0.1 * 0.1 + 0.001 * 10, 10);
  }
  expect(cost({ ...sized, input: 2, output: "10", cache_read: [0.2] })).toBeCloseTo(0.2 * 2 + 0.1 * 0.1 + 0.001 * 5, 10);
  // A tier without a usable size is skipped: the base rates apply.
  const flat = 0.2 * 1 + 0.1 * 0.1 + 0.001 * 5;
  for (const tier of [{ size: "200000" }, { size: -1 }, { size: [1] }, {}, "context", null]) {
    expect(cost({ input: 2, output: 10, tier })).toBeCloseTo(flat, 10);
  }
  expect(cost("junk", 7, null, [sized])).toBeCloseTo(flat, 10);
});

test("syncing keeps only the context tiers and rates it can price with", () => {
  const tiers = [
    { input: 2.0, output: 10.0, cache_read: 0.2, tier: { type: "context", size: 200000 } },
    { input: "3", output: 12, cache_write: -1, cache_read: null, extra: "dropped", tier: { size: 500000 } },
    { input: "3", output: [1], tier: { size: 600000 } },
    { input: 4, tier: { type: { nested: true }, size: 800000 } },
    { input: 1, tier: { size: -5 } },
    { input: 1, tier: { size: 1.5 } },
    { input: 1, tier: { size: "100" } },
    { input: 1 },
    "junk",
    null,
  ];
  const [row] = catalogRows({ anthropic: { models: { "claude-test": { cost: { input: 1, output: 5, tiers } } } } });
  expect(row.tiers).toEqual([
    { input: 2.0, output: 10.0, cache_read: 0.2, tier: { type: "context", size: 200000 } },
    { output: 12, tier: { size: 500000 } },
    { input: 4, tier: { size: 800000 } },
  ]);
  const none = catalogRows({ anthropic: { models: { m: { cost: { input: 1, output: 5, tiers: [{ input: 1 }, "x"] } } } } });
  expect(none[0].tiers).toBeNull();
  expect(catalogRows({ anthropic: { models: { m: { cost: { input: 1, output: 5, tiers: "x" } } } } })[0].tiers).toBeNull();
});

test("rates above 100,000 USD per 1M tokens are unknown, and a cost that overflows is unpriced", () => {
  const [row] = catalogRows({
    anthropic: { models: { m: { cost: { input: 1e300, output: 5, cache_read: 100_001, tiers: [
      { input: 2, output: 1e12, tier: { size: 200000 } },
    ] } } } },
  });
  expect([row.input, row.output, row.cache_read]).toEqual([null, 5, null]);
  expect(row.tiers).toEqual([{ input: 2, tier: { size: 200000 } }]);
  const small = { input_tokens: 1000, output_tokens: 1000, cache_read_tokens: 0, cache_write_tokens: 0 };
  // A stored row from before the checks: an out-of-range base rate makes the call unpriced.
  expect(costUsd(rates({ input: 1e300 }), small)).toBeNull();
  // Huge token counts at the largest allowed rate overflow to Infinity: unpriced, not stored.
  const huge = { input_tokens: 1e304, output_tokens: 1e304, cache_read_tokens: 0, cache_write_tokens: 0 };
  expect(costUsd(rates({ input: 100_000, output: 100_000 }), huge)).toBeNull();
});

test("default catalogs follow the kind and the base URL", () => {
  expect(defaultCatalog("openai")).toBe("openai");
  expect(defaultCatalog("bedrock")).toBe("amazon-bedrock");
  expect(defaultCatalog("openai", WORKERS_AI)).toBe("cloudflare-workers-ai");
  expect(defaultCatalog("openai", "https://res.openai.azure.com/openai/v1")).toBe("azure");
  expect(defaultCatalog("anthropic", "https://res.services.ai.azure.com/anthropic")).toBe("azure");
});

test("OpenAI chat sends only the options a run sets, and counts cached input", async () => {
  const fake = new FakeOpenAI();
  fake.usage = { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105, prompt_tokens_details: { cached_tokens: 40 } } as typeof fake.usage;
  const result = await complete(spec({}), "Be brief.", "Hello", fake.send);
  expect(result.text).toBe("OK");
  expect(result.usage).toEqual({ input_tokens: 100, output_tokens: 5, cache_read_tokens: 40, cache_write_tokens: 0 });
  expect(fake.requests[0]).toEqual({ model: "gpt-test-mini", messages: [{ role: "system", content: "Be brief." }, { role: "user", content: "Hello" }] });
  expect(fake.headers[0].get("Authorization")).toBe("Bearer " + PROVIDER_KEY);

  await complete(spec({ temperature: 0.2, maxTokens: 50 }), "", "Hello", fake.send);
  expect(fake.requests[1]).toMatchObject({ temperature: 0.2, max_tokens: 50, messages: [{ role: "user", content: "Hello" }] });
});

test("a provider failure is safe to show and says whether to retry", async () => {
  const fake = new FakeOpenAI();
  fake.failures = [429];
  const rejection = complete(spec({}), "", "Hello", fake.send);
  await expect(rejection).rejects.toMatchObject({ retryable: true });
  await expect(rejection).rejects.toThrow("The provider rate-limited the request.");
  fake.failures = [401];
  await expect(complete(spec({}), "", "Hello", fake.send)).rejects.toMatchObject({ retryable: false });
  expect(fake.requests).toHaveLength(2);
});

test("a request that outlives the timeout fails as a timeout, never retried", async () => {
  const hang: ProviderFetch = (_url, init) => new Promise((_, reject) => {
    init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
  });
  const failure = complete(spec({ timeoutMs: 100 }), "", "Hello", hang);
  await expect(failure).rejects.toMatchObject({ retryable: false });
  await expect(failure).rejects.toThrow("The provider request timed out.");
});

test("Anthropic and Google need their own key and never read the host's", async () => {
  process.env.ANTHROPIC_API_KEY = "sk-ant-host-key-should-not-be-used";
  process.env.GEMINI_API_KEY = "host-gemini-key";
  let requests = 0;
  const send: ProviderFetch = async () => {
    requests++;
    return new Response("{}");
  };
  for (const kind of ["anthropic", "google"] as const) {
    await expect(complete(spec({ kind, baseUrl: "", secret: {} }), "", "Hello", send)).rejects.toThrow("Enter an API key for this provider.");
  }
  expect(requests).toBe(0);
});
afterEach(() => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.GEMINI_API_KEY;
});

test("Anthropic gets max_tokens and the key, and reports cache tokens as input", async () => {
  const sent: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  const send: ProviderFetch = async (url, init) => {
    sent.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
    return Response.json({
      id: "msg_test", type: "message", role: "assistant", model: "claude-test", stop_reason: "end_turn", stop_sequence: null,
      content: [{ type: "text", text: " Hi there " }],
      usage: { input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 20, cache_creation_input_tokens: 5 },
    });
  };
  const result = await complete(spec({ kind: "anthropic", baseUrl: "", model: "claude-test" }), "Sys", "Hello", send);
  expect(result.text).toBe("Hi there");
  expect(result.usage).toEqual({ input_tokens: 35, output_tokens: 3, cache_read_tokens: 20, cache_write_tokens: 5 });
  expect(sent[0].url).toBe("https://api.anthropic.com/v1/messages");
  expect(sent[0].headers.get("authorization")).toBe("Bearer " + PROVIDER_KEY);
  expect(sent[0].body).toMatchObject({ max_tokens: 4096, system: "Sys", messages: [{ role: "user", content: "Hello" }] });
  expect(sent[0].body).not.toHaveProperty("temperature");
});

test("the OpenAI model list leaves out models that don't generate text", async () => {
  const fake = new FakeOpenAI();
  const catalog = await listModels(spec({}), [], fake.send);
  expect(catalog.models).toEqual(["gpt-test-large", "gpt-test-mini"]);
  expect(fake.requests).toHaveLength(0);
});

test("Workers AI lists text-generation models page by page on the account's host", async () => {
  const urls: string[] = [];
  const send: ProviderFetch = async (url, init) => {
    urls.push(url);
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer " + PROVIDER_KEY);
    const page = Number(new URL(url).searchParams.get("page"));
    const result = page === 1
      ? Array.from({ length: 50 }, (_, i) => ({ name: `@cf/test/model-${String(i).padStart(2, "0")}`, task: { name: i % 2 ? "Text Generation" : "Text-to-Image" } }))
      : [{ name: "@cf/test/last", task: { name: "text-generation" } }];
    return Response.json({ success: true, result });
  };
  const catalog = await listModels(spec({ baseUrl: WORKERS_AI }), [], send);
  expect(urls).toHaveLength(2);
  expect(urls.every((url) => url.startsWith(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/models/search?`))).toBe(true);
  expect(catalog.models).toHaveLength(26);
  expect(catalog.models).toContain("@cf/test/last");

  const denied: ProviderFetch = async () =>
    Response.json({ success: false, errors: [{ message: "Authentication error" }] }, { status: 401 });
  const failure = listModels(spec({ baseUrl: WORKERS_AI }), [], denied);
  await expect(failure).rejects.toThrow("The provider rejected the credentials. Workers AI answered 401: Authentication error");
  await expect(listModels(spec({ baseUrl: WORKERS_AI, secret: {} }), [], denied)).rejects.toThrow("Enter an API key");
});

test("Foundry checks the key once and returns the deployments typed in", async () => {
  const urls: string[] = [];
  const send: ProviderFetch = async (url, init) => {
    urls.push(url);
    expect(new Headers(init.headers).get("api-key")).toBe(PROVIDER_KEY);
    return Response.json({ data: [] });
  };
  const openaiCatalog = await listModels(spec({ baseUrl: "https://res.openai.azure.com/openai/v1" }), ["b-dep", "a-dep"], send);
  expect(openaiCatalog).toMatchObject({ models: ["a-dep", "b-dep"], deployments: true });
  const claudeCatalog = await listModels(spec({ kind: "anthropic", baseUrl: "https://res.services.ai.azure.com/anthropic" }), [], send);
  expect(claudeCatalog.models).toEqual([]);
  expect(urls).toEqual(["https://res.openai.azure.com/openai/v1/models", "https://res.services.ai.azure.com/openai/v1/models"]);

  const denied: ProviderFetch = async () => Response.json({ error: { message: "Access denied due to invalid subscription key " + PROVIDER_KEY } }, { status: 401 });
  const failure = listModels(spec({ baseUrl: "https://res.openai.azure.com/openai/v1" }), ["dep"], denied);
  await expect(failure).rejects.toThrow("The provider rejected the credentials. Foundry answered 401: Access denied");
  await expect(failure).rejects.not.toThrow(PROVIDER_KEY);
});
