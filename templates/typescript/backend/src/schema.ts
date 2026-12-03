import { char, decimal, index, int, json, mysqlEnum, mysqlTable, varchar } from "drizzle-orm/mysql-core";

export const sessions = mysqlTable("fstack_ts_sessions", {
  id: char("id", { length: 64 }).primaryKey(),
  expiresAt: char("expires_at", { length: 24 }).notNull(),
}, (table) => [index("fstack_ts_sessions_expiry").on(table.expiresAt)]);

export const loginAttempts = mysqlTable("fstack_ts_login_attempts", {
  window: char("window", { length: 24 }).primaryKey(),
  failures: int("failures", { unsigned: true }).notNull(),
});

export type Rates = {
  catalog_id: string;
  model_id: string;
  input: number;
  output: number;
  cache_read: number | null;
  cache_write: null;
  source: "manual";
};

export const calls = mysqlTable("fstack_ts_llm_calls", {
  id: char("id", { length: 36 }).primaryKey(),
  provider_name: varchar("provider_name", { length: 100 }).notNull(),
  provider_kind: varchar("provider_kind", { length: 32 }).notNull(),
  model: varchar("model", { length: 191 }).notNull(),
  prompt_key: varchar("prompt_key", { length: 64 }).notNull(),
  prompt_version: int("prompt_version", { unsigned: true }).notNull(),
  prompt_digest: char("prompt_digest", { length: 64 }).notNull(),
  status: mysqlEnum("status", ["ok", "error"]).notNull(),
  error: varchar("error", { length: 255 }),
  input_tokens: int("input_tokens", { unsigned: true }).notNull(),
  output_tokens: int("output_tokens", { unsigned: true }).notNull(),
  cache_read_tokens: int("cache_read_tokens", { unsigned: true }).notNull(),
  cache_write_tokens: int("cache_write_tokens", { unsigned: true }).notNull(),
  cost_usd: decimal("cost_usd", { precision: 20, scale: 10, mode: "number" }),
  pricing: json("pricing").$type<Rates>(),
  latency_ms: int("latency_ms", { unsigned: true }).notNull(),
  source: mysqlEnum("source", ["dashboard", "api"]).notNull(),
  created_at: char("created_at", { length: 24 }).notNull(),
}, (table) => [
  index("fstack_ts_calls_created").on(table.created_at),
  index("fstack_ts_calls_prompt").on(table.prompt_key, table.created_at),
]);
