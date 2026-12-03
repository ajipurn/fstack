import { z } from "zod";

const httpUrl = z.url({ protocol: /^https?$/ }).refine((value) => {
  const url = new URL(value);
  return !url.username && !url.password && !url.search && !url.hash;
}, "Use an HTTP(S) base URL without credentials, query parameters or fragments.");

const databaseUrl = z.url({ protocol: /^mysql$/ });
const rate = z.union([z.literal("").transform(() => undefined), z.coerce.number().min(0).max(100_000)]).optional();

export function readDatabaseUrl(env: NodeJS.ProcessEnv = process.env) {
  const parsed = databaseUrl.safeParse(env.APP_DATABASE_URL);
  if (!parsed.success) throw new Error("APP_DATABASE_URL must be a valid mysql:// URL.");
  return parsed.data;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const schema = z.object({
    APP_ACCESS_KEY: z.string().min(32).max(512),
    APP_ENVIRONMENT: z.enum(["development", "test", "production"]).default("development"),
    APP_HOST: z.string().min(1).default("127.0.0.1"),
    APP_PORT: z.coerce.number().int().min(1).max(65535).default(8710),
    APP_ALLOWED_ORIGINS: z.string().default("http://127.0.0.1:5710,http://localhost:5710"),
    APP_LLM_BASE_URL: httpUrl.default("https://api.openai.com/v1"),
    APP_LLM_MODEL: z.string().trim().max(191).default(""),
    APP_LLM_API_KEY: z.string().trim().default(""),
    APP_LLM_INPUT_RATE: rate,
    APP_LLM_OUTPUT_RATE: rate,
    APP_LLM_CACHE_READ_RATE: rate,
  });
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new Error("Invalid backend settings: " + parsed.error.issues.map((issue) => issue.path.join(".")).join(", "));
  }
  const settings = parsed.data;
  return {
    accessKey: settings.APP_ACCESS_KEY,
    environment: settings.APP_ENVIRONMENT,
    host: settings.APP_HOST,
    port: settings.APP_PORT,
    allowedOrigins: settings.APP_ALLOWED_ORIGINS.split(",").map((value) => value.trim()).filter(Boolean),
    llm: {
      url: settings.APP_LLM_BASE_URL.replace(/\/+$/, "") + "/chat/completions",
      model: settings.APP_LLM_MODEL,
      key: settings.APP_LLM_API_KEY,
      inputRate: settings.APP_LLM_INPUT_RATE,
      outputRate: settings.APP_LLM_OUTPUT_RATE,
      cacheReadRate: settings.APP_LLM_CACHE_READ_RATE,
    },
  };
}

export type Config = ReturnType<typeof readConfig>;
