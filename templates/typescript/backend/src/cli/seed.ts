// `make seed` (`bun run seed [--skip-prices]`): idempotent setup. Creates the database if it's
// missing, applies the migrations, turns prompts/*.md into prompts, creates the provider from
// APP_BOOTSTRAP_* when there are none, and loads models.dev prices. Never runs at API startup.
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { count } from "drizzle-orm";
import { z } from "zod";
import { readConfig, readDatabaseUrl, type Config } from "../config";
import { providerWrite } from "../contracts";
import { openDatabase, type Database } from "../db";
import { ApiError } from "../errors";
import { migrateDatabase } from "../migrate";
import { providers } from "../schema";
import { fetchCatalog, syncCatalog } from "../services/pricing";
import { syncFiles } from "../services/prompts";
import { createProvider } from "../services/providers";
import { hasAccessKey, toolConfig } from "./shared";

const PROMPTS = fileURLToPath(new URL("../../prompts", import.meta.url));
const say = (text: string) => console.log("  " + text);

async function seedPrompts(db: Database) {
  const lines = await db.transaction((tx) => syncFiles(tx, PROMPTS));
  for (const line of lines.length ? lines : ["prompts: up to date"]) say(line);
}

async function seedProvider(db: Database, config: Config) {
  const { kind, baseUrl, apiKey, model } = config.bootstrap;
  if (!kind) return;
  await db.transaction(async (tx) => {
    const [{ n }] = await tx.select({ n: count() }).from(providers);
    if (n) {
      say("provider: providers exist, skipped env bootstrap");
      return;
    }
    const body = providerWrite.parse({
      name: "Default", kind, base_url: baseUrl, models: model ? [model] : [], api_key: apiKey,
    });
    const created = await createProvider(tx, config, null, body);
    say(`provider: created '${created.name}' (${created.kind})`);
  });
}

async function seedPrices(db: Database, config: Config) {
  let data;
  try {
    data = await fetchCatalog(config.modelsDevUrl);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    say(`prices: skipped (${error.message})`);
    return;
  }
  const result = await db.transaction((tx) => syncCatalog(tx, data));
  say(`prices: ${result.models} models across ${result.catalogs} catalogs (models.dev)`);
}

function accessHint() {
  say(hasAccessKey()
    ? "access: sign in with APP_ACCESS_KEY from backend/.env"
    : "access: set APP_ACCESS_KEY in backend/.env (`make key` prints a fresh one)");
}

const { values } = parseArgs({ options: { "skip-prices": { type: "boolean", default: false } } });
console.log("seed");
const url = readDatabaseUrl();
let created: string | null;
try {
  created = await migrateDatabase(url);
} catch (error) {
  console.error(`seed failed: MySQL said ${(error as Error).message}\n` +
    "  Is MySQL running (`make db-up`), and does APP_DATABASE_URL in\n" +
    "  backend/.env have root's current password?");
  process.exit(1);
}
if (created) say(`database: created ${created}`);
say("schema: migrated");

const config = readConfig(toolConfig());
const database = openDatabase(url);
try {
  await seedPrompts(database.db);
  await seedProvider(database.db, config);
  if (!values["skip-prices"]) await seedPrices(database.db, config);
  accessHint();
} catch (error) {
  const detail = error instanceof z.ZodError
    ? error.issues.map((issue) => issue.message).join("; ")
    : error instanceof Error ? error.message : String(error);
  console.error(`seed failed: ${detail}`);
  process.exitCode = 1;
} finally {
  await database.close();
}
