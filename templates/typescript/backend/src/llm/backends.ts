// Provider kind → SDK. The only module that knows SDK specifics.
//
// Retries are owned by the application (an ambiguous failure may already be billed), so every
// client is built with retries off and the app's timeout. Keys are always passed explicitly:
// an SDK never falls back to a key, base URL or token from the host's environment.
import Anthropic from "@anthropic-ai/sdk";
import { BedrockClient, ListFoundationModelsCommand, ListInferenceProfilesCommand } from "@aws-sdk/client-bedrock";
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import { ProviderFailure, publicMessage, retryable } from "./errors";

export type ProviderKind = "openai" | "anthropic" | "bedrock" | "google";
export type ProviderFetch = (url: string, init: RequestInit) => Promise<Response>;
export type Secret = { api_key?: string; aws_access_key_id?: string; aws_secret_access_key?: string };

export type ModelSpec = {
  kind: ProviderKind;
  protocol: "chat" | "responses"; // openai only
  model: string;
  baseUrl: string;
  region: string;
  secret: Secret;
  temperature: number | null; // null = the model's own default (not sent)
  maxTokens: number | null; // null = the model's own default (not sent)
  timeoutMs: number;
};

/** Normalised so `input_tokens` always INCLUDES cached tokens. */
export type Usage = {
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
};
export const noUsage = (): Usage => ({ input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 });

// OpenAI-style catalogs list every model; these are clearly not text generation.
const NOT_TEXT = /embed|tts|whisper|dall-e|davinci|babbage|moderation|transcri|realtime|audio|image|sora/i;
const MAX_MODELS = 2000;
const WORKERS_AI_PAGE = 50;
const OPENAI_URL = "https://api.openai.com/v1";
const ANTHROPIC_URL = "https://api.anthropic.com";
export const ANTHROPIC_MAX_TOKENS = 4096;

// Cloudflare Workers AI is served as an "openai" provider at this URL. Its OpenAI-compatible
// API has no /models: the catalog is the account's model search.
export const WORKERS_AI_URL = /^(https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/[0-9a-f]{32}\/ai)\/v1$/i;

// Microsoft Foundry: a resource's OpenAI v1 endpoint (GPT, DeepSeek, Grok…) is an "openai"
// provider, its Claude endpoint an "anthropic" one. `model` is a deployment name, and an API
// key can't list the resource's deployments: they are typed in, and a test checks the key.
const FOUNDRY_RESOURCE = "([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)";
export const FOUNDRY_OPENAI_URL = new RegExp(
  `^https://${FOUNDRY_RESOURCE}\\.(?:openai\\.azure\\.com|services\\.ai\\.azure\\.com)/openai/v1$`, "i");
export const FOUNDRY_CLAUDE_URL = new RegExp(`^https://${FOUNDRY_RESOURCE}\\.services\\.ai\\.azure\\.com/anthropic$`, "i");
export const AZURE_AI_HOST = /^https?:\/\/[^/]+\.(?:openai|services\.ai|cognitiveservices)\.azure\.com(?:\/|$)/i;

// models.dev provider ids used for prices when a provider leaves catalog_id empty.
const DEFAULT_CATALOG: Record<ProviderKind, string> = {
  openai: "openai", anthropic: "anthropic", bedrock: "amazon-bedrock", google: "google",
};

/** `https://<resource>.<host>` of a Microsoft Foundry provider, else null. */
export function foundryRoot(kind: string, baseUrl: string) {
  if (kind === "openai" && FOUNDRY_OPENAI_URL.test(baseUrl)) return baseUrl.replace(/\/openai\/v1$/i, "");
  if (kind === "anthropic" && FOUNDRY_CLAUDE_URL.test(baseUrl)) return baseUrl.replace(/\/anthropic$/i, "");
  return null;
}

/** Pricing catalog for a provider whose catalog_id is blank. */
export function defaultCatalog(kind: string, baseUrl = "") {
  if (kind === "openai" && WORKERS_AI_URL.test(baseUrl)) return "cloudflare-workers-ai";
  if (foundryRoot(kind, baseUrl)) return "azure";
  return DEFAULT_CATALOG[kind as ProviderKind] ?? "";
}

export const secretValues = (secret: Secret) => Object.values(secret).filter((value): value is string => Boolean(value));

/** The provider's own key. Never undefined: an SDK would fall back to the host's env key. */
function requiredKey(spec: ModelSpec) {
  if (!spec.secret.api_key) throw new ProviderFailure("config", "Enter an API key for this provider.");
  return spec.secret.api_key;
}

const sdkFetch = (send: ProviderFetch) => (input: string | URL | Request, init?: RequestInit) =>
  input instanceof Request
    ? send(input.url, { method: input.method, headers: input.headers, body: input.body, signal: input.signal, ...init })
    : send(String(input), init ?? {});

function openai(spec: ModelSpec, send: ProviderFetch) {
  return new OpenAI({
    // Local servers (Ollama, vLLM) accept any key.
    apiKey: spec.secret.api_key || "not-needed",
    baseURL: spec.baseUrl || OPENAI_URL,
    organization: null,
    project: null,
    maxRetries: 0,
    timeout: spec.timeoutMs,
    fetch: sdkFetch(send),
  });
}

function anthropic(spec: ModelSpec, send: ProviderFetch) {
  const key = requiredKey(spec);
  return new Anthropic({
    // Passing the key keeps the SDK from reading ANTHROPIC_API_KEY or a credential profile.
    apiKey: key,
    authToken: null,
    // The SDK sends the key as a bearer token; Claude in Foundry reads it from x-api-key.
    defaultHeaders: foundryRoot(spec.kind, spec.baseUrl) ? { "x-api-key": key } : undefined,
    baseURL: spec.baseUrl || ANTHROPIC_URL,
    maxRetries: 0,
    timeout: spec.timeoutMs,
    fetch: sdkFetch(send),
  });
}

function google(spec: ModelSpec, send: ProviderFetch) {
  return new GoogleGenAI({
    apiKey: requiredKey(spec),
    vertexai: false,
    httpOptions: { timeout: spec.timeoutMs, retryOptions: { attempts: 1 }, fetch: sdkFetch(send) },
  });
}

/** AWS clients with the app's timeout and no retries. Blank keys = the default credential chain. */
function awsOptions(spec: ModelSpec) {
  const { aws_access_key_id: accessKeyId, aws_secret_access_key: secretAccessKey } = spec.secret;
  return {
    region: spec.region || "us-east-1",
    credentials: accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : undefined,
    maxAttempts: 1,
    requestHandler: { connectionTimeout: 10_000, requestTimeout: spec.timeoutMs },
  };
}

const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

/** Anthropic and Bedrock report cached input apart from input: fold it back in. */
export function normalizeUsage(kind: ProviderKind, raw: Usage): Usage {
  const extra = kind === "anthropic" || kind === "bedrock" ? raw.cache_read_tokens + raw.cache_write_tokens : 0;
  return { ...raw, input_tokens: raw.input_tokens + extra };
}

type Answer = { text: string; usage: Usage };

async function generate(spec: ModelSpec, system: string, user: string, send: ProviderFetch): Promise<Answer> {
  const temperature = spec.temperature ?? undefined;
  const maxTokens = spec.maxTokens ?? undefined;
  if (spec.kind === "openai" && spec.protocol === "responses") {
    const response = await openai(spec, send).responses.create({
      model: spec.model,
      instructions: system || undefined,
      input: user,
      temperature,
      max_output_tokens: maxTokens,
    });
    const usage = response.usage as (typeof response.usage & { input_tokens_details?: { cache_write_tokens?: number } }) | undefined;
    return {
      text: response.output_text ?? "",
      usage: {
        input_tokens: count(usage?.input_tokens),
        output_tokens: count(usage?.output_tokens),
        cache_read_tokens: count(usage?.input_tokens_details?.cached_tokens),
        cache_write_tokens: count(usage?.input_tokens_details?.cache_write_tokens),
      },
    };
  }
  if (spec.kind === "openai") {
    const response = await openai(spec, send).chat.completions.create({
      model: spec.model,
      messages: [...(system ? [{ role: "system" as const, content: system }] : []), { role: "user" as const, content: user }],
      temperature,
      max_tokens: maxTokens,
    });
    const usage = response.usage as (typeof response.usage & { prompt_tokens_details?: { cache_write_tokens?: number } }) | undefined;
    return {
      text: response.choices[0]?.message?.content ?? "",
      usage: {
        input_tokens: count(usage?.prompt_tokens),
        output_tokens: count(usage?.completion_tokens),
        cache_read_tokens: count(usage?.prompt_tokens_details?.cached_tokens),
        cache_write_tokens: count(usage?.prompt_tokens_details?.cache_write_tokens),
      },
    };
  }
  if (spec.kind === "anthropic") {
    // The SDK's types leave temperature out (newer models reject it); older ones still take it.
    const params: Anthropic.MessageCreateParamsNonStreaming & { temperature?: number } = {
      model: spec.model,
      // The Messages API requires max_tokens; runs fill in the model's output limit.
      max_tokens: maxTokens ?? ANTHROPIC_MAX_TOKENS,
      system: system || undefined,
      messages: [{ role: "user", content: user }],
      ...(temperature === undefined ? {} : { temperature }),
    };
    const message = await anthropic(spec, send).messages.create(params);
    return {
      text: message.content.map((block) => (block.type === "text" ? block.text : "")).join(""),
      usage: {
        input_tokens: count(message.usage.input_tokens),
        output_tokens: count(message.usage.output_tokens),
        cache_read_tokens: count(message.usage.cache_read_input_tokens),
        cache_write_tokens: count(message.usage.cache_creation_input_tokens),
      },
    };
  }
  if (spec.kind === "google") {
    const response = await google(spec, send).models.generateContent({
      model: spec.model,
      contents: user,
      config: { systemInstruction: system || undefined, temperature, maxOutputTokens: maxTokens },
    });
    const usage = response.usageMetadata;
    return {
      text: response.text ?? "",
      usage: {
        input_tokens: count(usage?.promptTokenCount),
        output_tokens: count(usage?.candidatesTokenCount),
        cache_read_tokens: count(usage?.cachedContentTokenCount),
        cache_write_tokens: 0,
      },
    };
  }
  const client = new BedrockRuntimeClient(awsOptions(spec));
  try {
    const response = await client.send(new ConverseCommand({
      modelId: spec.model,
      system: system ? [{ text: system }] : undefined,
      messages: [{ role: "user", content: [{ text: user }] }],
      // Newer Claude models reject temperature and top_p together: only temperature is sent.
      inferenceConfig: temperature === undefined && maxTokens === undefined ? undefined : { temperature, maxTokens },
    }));
    const usage = response.usage;
    return {
      text: (response.output?.message?.content ?? []).map((block) => block.text ?? "").join(""),
      usage: {
        input_tokens: count(usage?.inputTokens),
        output_tokens: count(usage?.outputTokens),
        cache_read_tokens: count(usage?.cacheReadInputTokens),
        cache_write_tokens: count(usage?.cacheWriteInputTokens),
      },
    };
  } finally {
    client.destroy();
  }
}

export type Completion = { text: string; usage: Usage; latencyMs: number };

/** A failed call: a safe message, the usage the provider reported, and whether to retry. */
export class CallFailed extends Error {
  constructor(message: string, readonly usage: Usage, readonly latencyMs: number, readonly retryable: boolean) {
    super(message);
  }
}

/** One model call. `system` and `user` are final text. Throws CallFailed. */
export async function complete(spec: ModelSpec, system: string, user: string, send: ProviderFetch = fetch): Promise<Completion> {
  const started = performance.now();
  try {
    const answer = await generate(spec, system, user, send);
    return {
      text: answer.text.trim(),
      usage: normalizeUsage(spec.kind, answer.usage),
      latencyMs: Math.round(performance.now() - started),
    };
  } catch (error) {
    const latency = Math.round(performance.now() - started);
    throw new CallFailed(publicMessage(error, secretValues(spec.secret)), noUsage(), latency, retryable(error));
  }
}

// ── model lists ──────────────────────────────────────────────────────────────

export type Catalog = { models: string[]; latencyMs: number; deployments: boolean };

/** The provider's model list: doubles as a connection test that costs no tokens. Throws CallFailed. */
export async function listModels(spec: ModelSpec, deployments: readonly string[] = [], send: ProviderFetch = fetch): Promise<Catalog> {
  const started = performance.now();
  try {
    const models = await modelIds(spec, deployments, send);
    return { models, latencyMs: Math.round(performance.now() - started), deployments: Boolean(foundryRoot(spec.kind, spec.baseUrl)) };
  } catch (error) {
    throw new CallFailed(publicMessage(error, secretValues(spec.secret)), noUsage(), Math.round(performance.now() - started), false);
  }
}

/** Text models the endpoint serves, sorted. Uses the same clients as generation. */
async function modelIds(spec: ModelSpec, deployments: readonly string[], send: ProviderFetch) {
  let ids: string[] = [];
  const foundry = foundryRoot(spec.kind, spec.baseUrl);
  const workersAi = spec.kind === "openai" ? WORKERS_AI_URL.exec(spec.baseUrl) : null;
  if (foundry) {
    await checkFoundryKey(spec, foundry, send);
    ids = [...deployments];
  } else if (workersAi) {
    ids = await workersAiModelIds(spec, workersAi[1], send);
  } else if (spec.kind === "openai") {
    for await (const model of openai(spec, send).models.list()) if (!NOT_TEXT.test(model.id)) ids.push(model.id);
  } else if (spec.kind === "anthropic") {
    for await (const model of anthropic(spec, send).models.list({ limit: 1000 })) ids.push(model.id);
  } else if (spec.kind === "google") {
    for await (const model of await google(spec, send).models.list()) {
      if ((model.supportedActions ?? []).includes("generateContent")) ids.push((model.name ?? "").replace(/^models\//, ""));
    }
  } else {
    ids = await bedrockModelIds(spec);
  }
  return [...new Set(ids.filter((id) => id.length > 0 && id.length <= 200))].sort().slice(0, MAX_MODELS);
}

/** Inference profiles (us.anthropic.…, needed by newer models) plus on-demand models. */
async function bedrockModelIds(spec: ModelSpec) {
  const client = new BedrockClient(awsOptions(spec));
  const ids: string[] = [];
  try {
    try {
      let token: string | undefined;
      for (let page = 0; page < 20; page++) {
        const result = await client.send(new ListInferenceProfilesCommand({ maxResults: 1000, typeEquals: "SYSTEM_DEFINED", nextToken: token }));
        for (const profile of result.inferenceProfileSummaries ?? []) {
          if (profile.status === "ACTIVE" && profile.inferenceProfileId) ids.push(profile.inferenceProfileId);
        }
        token = result.nextToken;
        if (!token) break;
      }
    } catch (error) {
      // Without bedrock:ListInferenceProfiles the on-demand models still list.
      if (!(error instanceof Error && error.name === "AccessDeniedException")) throw error;
    }
    const models = await client.send(new ListFoundationModelsCommand({ byOutputModality: "TEXT" }));
    for (const summary of models.modelSummaries ?? []) {
      const active = (summary.modelLifecycle?.status ?? "ACTIVE") === "ACTIVE";
      if (active && summary.modelId && (summary.inferenceTypesSupported ?? []).includes("ON_DEMAND")) ids.push(summary.modelId);
    }
    return ids;
  } finally {
    client.destroy();
  }
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const body: unknown = await response.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
}

/** Text Generation models in the account's catalog (same host and account as runs). */
async function workersAiModelIds(spec: ModelSpec, root: string, send: ProviderFetch) {
  const headers = { Authorization: "Bearer " + requiredKey(spec) };
  const ids: string[] = [];
  for (let page = 1; page <= MAX_MODELS / WORKERS_AI_PAGE; page++) {
    const response = await send(`${root}/models/search?page=${page}&per_page=${WORKERS_AI_PAGE}`, {
      headers, signal: AbortSignal.timeout(spec.timeoutMs),
    });
    const body = await readJson(response);
    if (!response.ok || body.success !== true) {
      const errors = (Array.isArray(body.errors) ? body.errors : [])
        .filter((error): error is { message?: unknown } => Boolean(error) && typeof error === "object")
        .map((error) => String(error.message ?? "")).join("; ");
      throw httpError("Workers AI", response, errors);
    }
    const models = Array.isArray(body.result) ? body.result as { name?: unknown; task?: { name?: unknown } }[] : [];
    for (const model of models) {
      const task = String(model.task?.name ?? "").toLowerCase().replaceAll("-", " ");
      if (task === "text generation" && typeof model.name === "string" && model.name) ids.push(model.name);
    }
    if (models.length < WORKERS_AI_PAGE) break;
  }
  return ids;
}

/**
 * One free request to the resource's OpenAI v1 model list (Claude's endpoint has none; the
 * same key opens both). That list is what the resource could deploy, not its deployments,
 * so only the answer's status matters.
 */
async function checkFoundryKey(spec: ModelSpec, root: string, send: ProviderFetch) {
  const response = await send(`${root}/openai/v1/models`, {
    headers: { "api-key": requiredKey(spec) }, signal: AbortSignal.timeout(spec.timeoutMs),
  });
  if (response.ok) {
    await response.body?.cancel().catch(() => {});
    return;
  }
  const error = (await readJson(response)).error as { message?: unknown } | undefined;
  throw httpError("Foundry", response, typeof error?.message === "string" ? error.message : "");
}

/** The failure a generation error of the same status would be, so it is worded alike. */
function httpError(service: string, response: Response, detail: string) {
  const status = response.status;
  const reason = detail || response.statusText || "HTTP " + status;
  const message = `${service} answered ${status}: ${reason}`;
  // A bad token is a 400 "Authentication failed" as well as a 401.
  if (status === 401 || status === 403 || /authentic/i.test(reason)) return new ProviderFailure("auth", message, status);
  if (status === 429) return new ProviderFailure("rate_limit", message, status);
  if (status >= 500) return new ProviderFailure("unavailable", message, status);
  return new ProviderFailure("invalid", message, status);
}
