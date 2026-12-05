// Model prices from models.dev (USD per 1M tokens) and per-call cost.
//
// `master_model_prices` holds only the catalogs in use: the first-party ones (the fallback
// for gateways and "best match" providers) plus each provider's own. `make prices` (or the
// Models page) refreshes them; saving a provider loads its catalog when it isn't there yet.
// Rows with source = manual are yours and never overwritten. Cost is computed once, at call
// time, and stored on the call with the rates used: history is never re-priced.
import { and, asc, count, countDistinct, eq, inArray, isNotNull, max, sql } from "drizzle-orm";
import type { Database, Executor } from "../db";
import { stamp } from "../db";
import { ApiError, unprocessable } from "../errors";
import { defaultCatalog, type ProviderFetch, type Usage } from "../llm/backends";
import { modelPrices, providers, type PriceTier, type Rates } from "../schema";

export const FIRST_PARTY = ["openai", "anthropic", "google", "amazon-bedrock", "cloudflare-workers-ai"];
const BEDROCK_PROFILE = /^(?:us|eu|apac|au|ca|jp|global|us-gov)\./;
const INSERT_CHUNK = 500;

type PriceRow = typeof modelPrices.$inferSelect;
type NewPriceRow = typeof modelPrices.$inferInsert;

const ratesOf = (row: PriceRow): Rates => ({
  catalog_id: row.catalog_id,
  model_id: row.model_id,
  input: row.input,
  output: row.output,
  cache_read: row.cache_read,
  cache_write: row.cache_write,
  tiers: row.tiers ?? [],
  source: row.source,
  output_limit: row.output_limit,
});

/** Exact match first, then progressively looser matches. Null = unpriced. */
export async function findRates(db: Executor, catalogId: string, model: string): Promise<Rates | null> {
  const stripped = model.replace(BEDROCK_PROFILE, "");
  const candidates: [string, string][] = [[catalogId, model]];
  if (stripped !== model) candidates.push([catalogId, stripped]);
  for (const [catalog, id] of candidates) {
    if (!catalog) continue;
    const [row] = await db.select().from(modelPrices)
      .where(and(eq(modelPrices.catalog_id, catalog), eq(modelPrices.model_id, id))).limit(1);
    if (row && row.input !== null) return ratesOf(row);
  }
  // The same model id from a first-party catalog (a proxy serving gpt-5.4), or the id after
  // the vendor prefix ("openai/gpt-5.4" on OpenRouter-style gateways).
  const names = [...new Set([stripped, stripped.split("/").at(-1) ?? stripped])];
  const rows = await db.select().from(modelPrices)
    .where(and(inArray(modelPrices.model_id, names), isNotNull(modelPrices.input)));
  const rank = (row: PriceRow) => (FIRST_PARTY.includes(row.catalog_id) ? 0 : 1);
  rows.sort((a, b) => rank(a) - rank(b) || (a.catalog_id < b.catalog_id ? -1 : a.catalog_id > b.catalog_id ? 1 : 0));
  return rows[0] ? ratesOf(rows[0]) : null;
}

type Prices = { input: number | null; output: number | null; cache_read: number | null; cache_write: number | null };
const PRICE_KEYS = ["input", "output", "cache_read", "cache_write"] as const;

const rate = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);
const limit = (value: unknown) => (Number.isInteger(value) && (value as number) >= 0 ? value as number : null);
const object = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null);
// USD per 1M tokens. A manual price (contracts.ts) allows the same; no model costs near it,
// and a bound keeps each cost, and the usage summary's SUM of them, finite.
const MAX_RATE = 100_000;
/** A price per 1M tokens: what `rate` accepts, up to MAX_RATE. */
const usdRate = (value: unknown) => {
  const accepted = rate(value);
  return accepted !== null && accepted <= MAX_RATE ? accepted : null;
};

/**
 * The rates for this many input tokens: the largest context tier below them, if any. A tier's
 * size or rate that isn't a finite non-negative number is ignored (a stored row may predate
 * the sync's checks).
 */
function tier(rates: Rates, inputTokens: number): Prices {
  const chosen: Prices = {
    input: usdRate(rates.input), output: usdRate(rates.output),
    cache_read: usdRate(rates.cache_read), cache_write: usdRate(rates.cache_write),
  };
  let best = 0;
  for (const value of Array.isArray(rates.tiers) ? rates.tiers : []) {
    const entry = object(value);
    const size = rate(object(entry?.tier)?.size);
    if (!entry || size === null || inputTokens <= size || size <= best) continue;
    best = size;
    for (const key of PRICE_KEYS) {
      const price = usdRate(entry[key]);
      if (price !== null) chosen[key] = price;
    }
  }
  return chosen;
}

/** USD for one call, null = unpriced. Cache tokens bill at their own rate (the input rate if unknown). */
export function costUsd(rates: Rates | null, usage: Usage): number | null {
  if (!rates || rates.input === null || rates.output === null) return null;
  const price = tier(rates, usage.input_tokens);
  if (price.input === null || price.output === null) return null;
  const read = price.cache_read ?? price.input;
  const write = price.cache_write ?? price.input;
  const uncached = Math.max(0, usage.input_tokens - usage.cache_read_tokens - usage.cache_write_tokens);
  const total = (uncached * price.input + usage.cache_read_tokens * read + usage.cache_write_tokens * write +
    usage.output_tokens * price.output) / 1_000_000;
  // Unpriced rather than Infinity: MySQL refuses it, and JSON can't carry it.
  return Number.isFinite(total) ? Number(total.toFixed(10)) : null;
}

// ── models.dev sync ──────────────────────────────────────────────────────────

export type ModelsDev = Record<string, unknown>;

export async function fetchCatalog(url: string, send: ProviderFetch = fetch): Promise<ModelsDev> {
  let data: unknown;
  try {
    const response = await send(url, { redirect: "follow", signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error("HTTP " + response.status);
    data = await response.json();
  } catch (error) {
    throw new ApiError(502, `Could not download prices from ${url}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new ApiError(502, "models.dev returned an unexpected payload.");
  return data as ModelsDev;
}

/**
 * A models.dev context tier, checked like the base rates: kept only with a whole-number
 * `tier.size` and at least one rate, and with only the rates `usdRate` accepts.
 */
function priceTier(value: unknown): PriceTier | null {
  const entry = object(value);
  const bounds = object(entry?.tier);
  const size = limit(bounds?.size);
  if (!entry || !bounds || size === null) return null;
  const prices: PriceTier = {};
  for (const key of PRICE_KEYS) {
    const price = usdRate(entry[key]);
    if (price !== null) prices[key] = price;
  }
  if (!Object.keys(prices).length) return null;
  return { ...prices, tier: typeof bounds.type === "string" ? { type: bounds.type.slice(0, 40), size } : { size } };
}

/** First-party catalogs (findRates falls back to them) and every provider's own. */
export async function catalogsInUse(db: Executor) {
  const used = new Set(FIRST_PARTY);
  const rows = await db.select({ kind: providers.kind, base_url: providers.base_url, catalog_id: providers.catalog_id }).from(providers);
  for (const row of rows) used.add(row.catalog_id || defaultCatalog(row.kind, row.base_url));
  used.delete("");
  return used;
}

/** Catalogs in use that have no models.dev rows yet. */
export async function missingCatalogs(db: Executor) {
  const loaded = await db.selectDistinct({ catalog_id: modelPrices.catalog_id }).from(modelPrices)
    .where(eq(modelPrices.source, "models.dev"));
  const used = await catalogsInUse(db);
  for (const row of loaded) used.delete(row.catalog_id);
  return used;
}

export function catalogRows(data: ModelsDev, catalogs?: ReadonlySet<string>): NewPriceRow[] {
  const now = stamp();
  const rows: NewPriceRow[] = [];
  for (const [catalogId, provider] of Object.entries(data)) {
    if (catalogs && !catalogs.has(catalogId)) continue;
    const models = object(object(provider)?.models);
    if (!models) continue;
    for (const [modelId, value] of Object.entries(models)) {
      const model = object(value);
      if (!model) continue;
      const cost = object(model.cost) ?? {};
      const limits = object(model.limit) ?? {};
      const tiers = (Array.isArray(cost.tiers) ? cost.tiers : []).map(priceTier)
        .filter((entry): entry is PriceTier => entry !== null);
      rows.push({
        catalog_id: catalogId.slice(0, 80),
        model_id: modelId.slice(0, 200),
        name: String(model.name || modelId).slice(0, 200),
        input: usdRate(cost.input),
        output: usdRate(cost.output),
        cache_read: usdRate(cost.cache_read),
        cache_write: usdRate(cost.cache_write),
        tiers: tiers.length ? tiers : null,
        context_limit: limit(limits.context),
        output_limit: limit(limits.output),
        reasoning: Boolean(model.reasoning),
        source: "models.dev",
        updated_at: now,
      });
    }
  }
  return rows;
}

/**
 * Load models.dev rows for the catalogs in use, replacing the ones there; catalogs no provider
 * uses any more are dropped. `only` loads just those catalogs and leaves the rest alone.
 * Manual overrides are never touched.
 */
export async function syncCatalog(db: Executor, data: ModelsDev, only?: ReadonlySet<string>) {
  const rows = catalogRows(data, only ?? await catalogsInUse(db));
  if (!rows.length && !only) throw unprocessable("The models.dev payload had none of the catalogs in use.");
  const manual = new Set((await db.select({ catalog_id: modelPrices.catalog_id, model_id: modelPrices.model_id })
    .from(modelPrices).where(eq(modelPrices.source, "manual"))).map((row) => row.catalog_id + "\n" + row.model_id));
  if (!only) {
    await db.delete(modelPrices).where(eq(modelPrices.source, "models.dev"));
  } else if (only.size) {
    await db.delete(modelPrices).where(and(eq(modelPrices.source, "models.dev"), inArray(modelPrices.catalog_id, [...only])));
  }
  const seen = new Set<string>();
  const fresh = rows.filter((row) => {
    const key = row.catalog_id + "\n" + row.model_id;
    if (manual.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  for (let start = 0; start < fresh.length; start += INSERT_CHUNK) {
    await db.insert(modelPrices).values(fresh.slice(start, start + INSERT_CHUNK));
  }
  return { models: fresh.length, catalogs: new Set(fresh.map((row) => row.catalog_id)).size, manual_kept: manual.size };
}

/** Load the prices of catalogs that providers use but nobody loaded yet. Failures only log. */
export async function loadMissingCatalogs(db: Database, url: string, send: ProviderFetch = fetch) {
  const missing = await missingCatalogs(db);
  if (!missing.size) return;
  try {
    const data = await fetchCatalog(url, send);
    await db.transaction((tx) => syncCatalog(tx, data, missing));
  } catch (error) {
    console.warn("Prices not loaded:", error instanceof ApiError ? error.message : (error as Error).name);
  }
}

export type ManualRates = { input: number; output: number; cache_read?: number | null; cache_write?: number | null };

export async function setManualPrice(db: Executor, catalogId: string, modelId: string, rates: ManualRates, name = "") {
  await db.delete(modelPrices).where(and(eq(modelPrices.catalog_id, catalogId), eq(modelPrices.model_id, modelId)));
  await db.insert(modelPrices).values({
    catalog_id: catalogId,
    model_id: modelId,
    name: name || modelId,
    input: rates.input,
    output: rates.output,
    cache_read: rates.cache_read ?? null,
    cache_write: rates.cache_write ?? null,
    tiers: null,
    context_limit: null,
    output_limit: null,
    reasoning: false,
    source: "manual",
    updated_at: stamp(),
  });
}

export async function catalogSummary(db: Executor) {
  const [row] = await db.select({
    models: count(),
    catalogs: countDistinct(modelPrices.catalog_id),
    updated_at: max(modelPrices.updated_at),
  }).from(modelPrices);
  return { models: row?.models ?? 0, catalogs: row?.catalogs ?? 0, updated_at: row?.updated_at ?? null };
}

export function listCatalogs(db: Executor) {
  return db.select({ catalog_id: modelPrices.catalog_id, models: count() }).from(modelPrices)
    .groupBy(modelPrices.catalog_id).orderBy(asc(modelPrices.catalog_id));
}

export async function searchModels(db: Executor, options: { catalog?: string; q?: string; limit?: number } = {}) {
  const needle = options.q ? "%" + options.q.toLowerCase().replace(/[\\%_]/g, "\\$&") + "%" : null;
  const rows = await db.select().from(modelPrices).where(and(
    options.catalog ? eq(modelPrices.catalog_id, options.catalog) : undefined,
    needle ? sql`(lower(${modelPrices.model_id}) like ${needle} or lower(${modelPrices.name}) like ${needle})` : undefined,
  )).orderBy(asc(modelPrices.catalog_id), asc(modelPrices.model_id))
    .limit(Math.max(1, Math.min(options.limit ?? 100, 500)));
  return rows.map((row) => ({ ...row, tiers: row.tiers ?? [] }));
}

/** One price row by its exact key, as the Models page lists it. */
export async function priceRow(db: Executor, catalogId: string, modelId: string) {
  const [row] = await db.select().from(modelPrices)
    .where(and(eq(modelPrices.catalog_id, catalogId), eq(modelPrices.model_id, modelId))).limit(1);
  return row ? { ...row, tiers: row.tiers ?? [] } : null;
}
