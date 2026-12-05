import { sql } from "drizzle-orm";
import {
  boolean, char, decimal, double, foreignKey, index, int, json, longtext, mysqlEnum, mysqlTable, primaryKey,
  text, unique, varchar,
} from "drizzle-orm/mysql-core";

// Conventions: a table's name starts with what it holds, and its keys' names with the same
// prefix: `master_` for reference and configuration data people maintain (providers, prompts,
// prices), `trans_` for records the app produces as work happens (calls, jobs), `sys_` for the
// framework's own machinery (sessions, login attempts, settings, audit log, worker heartbeats;
// the migration history is `sys_migrations`). Ids are uuid char(36); timestamps are UTC ISO
// strings, char(24), sortable as text; lease and heartbeat times are epoch seconds. Rows that
// can be edited concurrently carry an integer `revision` (optimistic lock).
const stamp = (name: string) => char(name, { length: 24 });
const actor = (name: string) => varchar(name, { length: 16 });

export const sessions = mysqlTable("sys_sessions", {
  id: char("id", { length: 64 }).primaryKey(),
  expiresAt: char("expires_at", { length: 24 }).notNull(),
}, (table) => [index("sys_sessions_expiry").on(table.expiresAt)]);

export const loginAttempts = mysqlTable("sys_login_attempts", {
  window: char("window", { length: 24 }).primaryKey(),
  failures: int("failures", { unsigned: true }).notNull(),
});

export const PROVIDER_KINDS = ["openai", "anthropic", "bedrock", "google"] as const;

// "openai" also covers every OpenAI-compatible endpoint (Workers AI, Foundry, vLLM, Ollama…).
export const providers = mysqlTable("master_providers", {
  id: char("id", { length: 36 }).primaryKey(),
  name: varchar("name", { length: 160 }).notNull(),
  kind: mysqlEnum("kind", PROVIDER_KINDS).notNull(),
  protocol: mysqlEnum("protocol", ["chat", "responses"]).notNull().default("chat"),
  base_url: varchar("base_url", { length: 500 }).notNull().default(""),
  region: varchar("region", { length: 60 }).notNull().default(""),
  // models.dev provider id used for prices; "" means derived from kind and base URL.
  catalog_id: varchar("catalog_id", { length: 80 }).notNull().default(""),
  models: json("models").$type<string[]>().notNull(),
  encrypted_secret: text("encrypted_secret").notNull(),
  secret_hint: varchar("secret_hint", { length: 40 }).notNull().default(""),
  enabled: boolean("enabled").notNull().default(true),
  revision: int("revision", { unsigned: true }).notNull().default(1),
  last_tested_at: stamp("last_tested_at"),
  last_test_ok: boolean("last_test_ok"),
  last_test_ms: int("last_test_ms", { unsigned: true }),
  last_test_message: varchar("last_test_message", { length: 500 }),
  created_at: stamp("created_at").notNull(),
  updated_at: stamp("updated_at").notNull(),
}, (table) => [unique("master_providers_name").on(table.name)]);

export type PriceTier = Record<string, unknown>;

// USD per 1M tokens, as published by models.dev, or set by hand (`source = manual`).
export const modelPrices = mysqlTable("master_model_prices", {
  catalog_id: varchar("catalog_id", { length: 80 }).notNull(),
  model_id: varchar("model_id", { length: 200 }).notNull(),
  name: varchar("name", { length: 200 }).notNull().default(""),
  input: double("input"),
  output: double("output"),
  cache_read: double("cache_read"),
  cache_write: double("cache_write"),
  tiers: json("tiers").$type<PriceTier[]>(),
  context_limit: int("context_limit", { unsigned: true }),
  output_limit: int("output_limit", { unsigned: true }),
  reasoning: boolean("reasoning").notNull().default(false),
  source: mysqlEnum("source", ["models.dev", "manual"]).notNull().default("models.dev"),
  updated_at: stamp("updated_at").notNull(),
}, (table) => [
  primaryKey({ name: "master_model_prices_pk", columns: [table.catalog_id, table.model_id] }),
  index("master_model_prices_model").on(table.model_id),
]);

export const prompts = mysqlTable("master_prompts", {
  key: varchar("key", { length: 80 }).primaryKey(),
  name: varchar("name", { length: 160 }).notNull(),
  description: varchar("description", { length: 500 }).notNull().default(""),
  // The version runs use by default. Rolling back is pointing it at an older version.
  active_version_id: char("active_version_id", { length: 36 }),
  revision: int("revision", { unsigned: true }).notNull().default(1),
  created_at: stamp("created_at").notNull(),
  updated_at: stamp("updated_at").notNull(),
});

export const promptVersions = mysqlTable("master_prompt_versions", {
  id: char("id", { length: 36 }).primaryKey(),
  prompt_key: varchar("prompt_key", { length: 80 }).notNull(),
  version: int("version", { unsigned: true }).notNull(),
  status: mysqlEnum("status", ["draft", "published", "retired"]).notNull(),
  system: longtext("system").notNull(),
  user_template: longtext("user_template").notNull(),
  variables: json("variables").$type<string[]>().notNull(),
  note: varchar("note", { length: 500 }).notNull().default(""),
  source: mysqlEnum("source", ["ui", "file"]).notNull().default("ui"),
  digest: char("digest", { length: 64 }).notNull(),
  revision: int("revision", { unsigned: true }).notNull().default(1),
  created_by: actor("created_by"),
  created_at: stamp("created_at").notNull(),
  published_at: stamp("published_at"),
  // MySQL has no partial unique index: a column that is only set on drafts makes
  // "one draft per prompt" a unique constraint.
  draft_key: varchar("draft_key", { length: 80 })
    .generatedAlwaysAs(sql`(case when \`status\` = 'draft' then \`prompt_key\` else null end)`, { mode: "stored" }),
}, (table) => [
  unique("master_prompt_versions_number").on(table.prompt_key, table.version),
  unique("master_prompt_versions_draft").on(table.draft_key),
  foreignKey({ name: "master_prompt_versions_prompt", columns: [table.prompt_key], foreignColumns: [prompts.key] }),
]);

/** The rates a call was priced with (USD per 1M tokens), kept on the call. */
export type Rates = {
  catalog_id: string;
  model_id: string;
  input: number | null;
  output: number | null;
  cache_read: number | null;
  cache_write: number | null;
  tiers: PriceTier[];
  source: "models.dev" | "manual";
  output_limit: number | null;
};

export const calls = mysqlTable("trans_llm_calls", {
  id: char("id", { length: 36 }).primaryKey(),
  provider_id: char("provider_id", { length: 36 }),
  provider_name: varchar("provider_name", { length: 160 }).notNull(),
  provider_kind: varchar("provider_kind", { length: 40 }).notNull(),
  model: varchar("model", { length: 200 }).notNull(),
  prompt_key: varchar("prompt_key", { length: 80 }).notNull(),
  prompt_version_id: char("prompt_version_id", { length: 36 }),
  prompt_version: int("prompt_version", { unsigned: true }),
  prompt_digest: char("prompt_digest", { length: 64 }),
  status: mysqlEnum("status", ["ok", "error"]).notNull(),
  error: varchar("error", { length: 1000 }),
  input_tokens: int("input_tokens", { unsigned: true }).notNull(),
  output_tokens: int("output_tokens", { unsigned: true }).notNull(),
  cache_read_tokens: int("cache_read_tokens", { unsigned: true }).notNull(),
  cache_write_tokens: int("cache_write_tokens", { unsigned: true }).notNull(),
  // NULL = no price known for the model: shown as "unpriced", never as $0.
  cost_usd: decimal("cost_usd", { precision: 20, scale: 10, mode: "number" }),
  pricing: json("pricing").$type<Rates>(),
  latency_ms: int("latency_ms", { unsigned: true }).notNull(),
  source: mysqlEnum("source", ["dashboard", "api", "job"]).notNull(),
  job_id: char("job_id", { length: 36 }),
  user_id: actor("user_id"),
  // Rendered prompt and output, only with APP_LOG_LLM_PAYLOADS=true.
  request: json("request"),
  response: longtext("response"),
  created_at: stamp("created_at").notNull(),
}, (table) => [
  index("trans_calls_created").on(table.created_at),
  index("trans_calls_prompt").on(table.prompt_key, table.created_at),
  index("trans_calls_model").on(table.model, table.created_at),
]);

export const JOB_STATUSES = ["queued", "running", "succeeded", "failed", "interrupted", "cancelled"] as const;

// Background jobs leased from MySQL. A job whose lease is lost becomes `interrupted`, never
// replayed: the provider may already have billed the request.
export const jobs = mysqlTable("trans_jobs", {
  id: char("id", { length: 36 }).primaryKey(),
  kind: varchar("kind", { length: 80 }).notNull(),
  payload: json("payload").$type<Record<string, unknown>>().notNull(),
  status: mysqlEnum("status", JOB_STATUSES).notNull(),
  result: json("result"),
  error: varchar("error", { length: 1000 }),
  attempts: int("attempts", { unsigned: true }).notNull().default(0),
  lease_token: char("lease_token", { length: 36 }),
  lease_until: double("lease_until"),
  created_by: actor("created_by"),
  created_at: stamp("created_at").notNull(),
  started_at: stamp("started_at"),
  finished_at: stamp("finished_at"),
}, (table) => [
  index("trans_jobs_status").on(table.status, table.created_at),
  index("trans_jobs_lease").on(table.status, table.lease_until),
]);

export const workerHeartbeats = mysqlTable("sys_worker_heartbeats", {
  id: char("id", { length: 36 }).primaryKey(),
  host: varchar("host", { length: 255 }).notNull(),
  last_seen: double("last_seen").notNull(),
  started_at: stamp("started_at").notNull(),
});

// Workspace-wide preferences from Configure → Layout: one row per key, the value as JSON.
// A key without a row reads as its default (settings.ts), so a new key needs no migration.
export const settings = mysqlTable("sys_settings", {
  key: varchar("key", { length: 80 }).primaryKey(),
  value: json("value").notNull(),
  updated_at: stamp("updated_at").notNull(),
  updated_by: actor("updated_by"),
});

export const auditEvents = mysqlTable("sys_audit_events", {
  id: char("id", { length: 36 }).primaryKey(),
  actor: actor("actor"), // dashboard | api | null (seed)
  entity_id: varchar("entity_id", { length: 160 }).notNull(),
  action: varchar("action", { length: 80 }).notNull(),
  detail: json("detail").$type<Record<string, unknown>>().notNull(),
  created_at: stamp("created_at").notNull(),
}, (table) => [index("sys_audit_entity").on(table.entity_id, table.created_at)]);
