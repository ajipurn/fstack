import { z } from "zod";

const httpUrl = z.url({ protocol: /^https?$/ }).refine((value) => {
  const url = new URL(value);
  return !url.username && !url.password && !url.search && !url.hash;
}, "Use an HTTP(S) base URL without credentials, query parameters or fragments.");

const databaseUrl = z.url({ protocol: /^mysql$/ });
const flag = z.enum(["true", "false", "1", "0", ""]).default("false").transform((value) => value === "true" || value === "1");

export function readDatabaseUrl(env: NodeJS.ProcessEnv = process.env) {
  const parsed = databaseUrl.safeParse(env.APP_DATABASE_URL);
  if (!parsed.success) throw new Error("APP_DATABASE_URL must be a valid mysql:// URL.");
  return parsed.data;
}

/** Every env var the backend reads. Nothing else reads `process.env`. */
export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const schema = z.object({
    APP_ACCESS_KEY: z.string().min(32).max(512),
    APP_ENVIRONMENT: z.enum(["development", "test", "production"]).default("development"),
    APP_HOST: z.string().min(1).default("127.0.0.1"),
    APP_PORT: z.coerce.number().int().min(1).max(65535).default(8710),
    APP_ALLOWED_ORIGINS: z.string().default("http://127.0.0.1:5710,http://localhost:5710"),
    // Provider keys at rest: AES-256-GCM with a 32-byte key (hex or base64).
    APP_ENCRYPTION_KEY: z.string().trim().default(""),
    // An optional provider `make seed` creates when there are none.
    APP_BOOTSTRAP_PROVIDER_KIND: z.enum(["", "openai", "anthropic", "bedrock", "google"]).default(""),
    APP_BOOTSTRAP_PROVIDER_BASE_URL: z.string().trim().default(""),
    APP_BOOTSTRAP_PROVIDER_API_KEY: z.string().trim().default(""),
    APP_BOOTSTRAP_MODEL: z.string().trim().max(200).default(""),
    APP_LOG_LLM_PAYLOADS: flag,
    APP_MODELS_DEV_URL: httpUrl.default("https://models.dev/api.json"),
    APP_LLM_TIMEOUT_SECONDS: z.coerce.number().positive().max(3600).default(120),
    APP_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(2),
  });
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new Error("Invalid backend settings: " + parsed.error.issues.map((issue) => issue.path.join(".")).join(", "));
  }
  const settings = parsed.data;
  if (settings.APP_ENVIRONMENT === "production" && !settings.APP_ENCRYPTION_KEY) {
    throw new Error("APP_ENCRYPTION_KEY must be set in production (a 32-byte key).");
  }
  return {
    accessKey: settings.APP_ACCESS_KEY,
    environment: settings.APP_ENVIRONMENT,
    host: settings.APP_HOST,
    port: settings.APP_PORT,
    allowedOrigins: settings.APP_ALLOWED_ORIGINS.split(",").map((value) => value.trim()).filter(Boolean),
    encryptionKey: settings.APP_ENCRYPTION_KEY,
    bootstrap: {
      kind: settings.APP_BOOTSTRAP_PROVIDER_KIND,
      baseUrl: settings.APP_BOOTSTRAP_PROVIDER_BASE_URL,
      apiKey: settings.APP_BOOTSTRAP_PROVIDER_API_KEY,
      model: settings.APP_BOOTSTRAP_MODEL,
    },
    logPayloads: settings.APP_LOG_LLM_PAYLOADS,
    modelsDevUrl: settings.APP_MODELS_DEV_URL,
    llmTimeoutMs: settings.APP_LLM_TIMEOUT_SECONDS * 1000,
    workerConcurrency: settings.APP_WORKER_CONCURRENCY,
  };
}

export type Config = ReturnType<typeof readConfig>;
