//! Model prices from models.dev (USD per million tokens), and what one call cost.
//!
//! `master_model_prices` holds only the catalogs in use: the first-party ones (the fallback
//! for gateways) plus each provider's own. Configure → Models & pricing syncs them; saving a
//! provider loads its catalog when it isn't there yet. Rows with `source = manual` are yours
//! and a sync never overwrites them. A call's cost is computed once, when it is made, and
//! stored with the rates used: history is never re-priced.

use std::collections::BTreeSet;
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::types::Json;
use sqlx::{FromRow, MySqlConnection, MySqlPool, QueryBuilder};

use crate::error::{ApiError, ApiResult};
use crate::providers;

pub const FIRST_PARTY: [&str; 5] = [
    "openai",
    "anthropic",
    "google",
    "amazon-bedrock",
    "cloudflare-workers-ai",
];
/// USD per million tokens. No model costs near it, and a bound keeps every cost (and a sum of
/// them) finite.
const MAX_RATE: f64 = 100_000.0;
const INSERT_CHUNK: usize = 500;
const PRICE_KEYS: [&str; 4] = ["input", "output", "cache_read", "cache_write"];

/// Tokens of one call. `input_tokens` includes the cached ones.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Usage {
    pub input_tokens: u32,
    pub output_tokens: u32,
    pub cache_read_tokens: u32,
    pub cache_write_tokens: u32,
}

/// The rates a call was priced with, kept on the call (`trans_llm_calls.pricing`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Rates {
    pub catalog_id: String,
    pub model_id: String,
    pub input: Option<f64>,
    pub output: Option<f64>,
    pub cache_read: Option<f64>,
    pub cache_write: Option<f64>,
    pub tiers: Vec<Value>,
    pub source: String,
    pub output_limit: Option<u32>,
}

/// A price row as Configure → Models & pricing lists it.
#[derive(Debug, Serialize, FromRow)]
pub struct Price {
    pub catalog_id: String,
    pub model_id: String,
    pub name: String,
    pub input: Option<f64>,
    pub output: Option<f64>,
    pub cache_read: Option<f64>,
    pub cache_write: Option<f64>,
    #[serde(serialize_with = "tiers_or_empty")]
    pub tiers: Option<Json<Vec<Value>>>,
    pub context_limit: Option<u32>,
    pub output_limit: Option<u32>,
    pub reasoning: bool,
    pub source: String,
    pub updated_at: DateTime<Utc>,
}

fn tiers_or_empty<S: serde::Serializer>(tiers: &Option<Json<Vec<Value>>>, serializer: S) -> Result<S::Ok, S::Error> {
    tiers
        .as_ref()
        .map_or(&[][..], |tiers| tiers.0.as_slice())
        .serialize(serializer)
}

impl Price {
    fn rates(self) -> Rates {
        Rates {
            catalog_id: self.catalog_id,
            model_id: self.model_id,
            input: self.input,
            output: self.output,
            cache_read: self.cache_read,
            cache_write: self.cache_write,
            tiers: self.tiers.map(|tiers| tiers.0).unwrap_or_default(),
            source: self.source,
            output_limit: self.output_limit,
        }
    }
}

macro_rules! price_fields {
    () => {
        "catalog_id, model_id, name, input, output, cache_read, cache_write, tiers, \
     context_limit, output_limit, reasoning, source, updated_at"
    };
}

/// Bedrock's cross-region inference profiles (`us.anthropic.…`) are priced as the model.
fn without_profile(model: &str) -> &str {
    const PROFILES: [&str; 8] = ["us.", "eu.", "apac.", "au.", "ca.", "jp.", "global.", "us-gov."];
    PROFILES
        .iter()
        .find_map(|prefix| model.strip_prefix(prefix))
        .unwrap_or(model)
}

/// The exact model in the provider's catalog first, then looser matches: the same id in a
/// first-party catalog (a proxy serving gpt-5.4), or the id after a vendor prefix
/// ("openai/gpt-5.4" on OpenRouter-style gateways). None: unpriced.
pub async fn find_rates(conn: &mut MySqlConnection, catalog_id: &str, model: &str) -> sqlx::Result<Option<Rates>> {
    let stripped = without_profile(model);
    let mut exact = vec![model];
    if stripped != model {
        exact.push(stripped);
    }
    if !catalog_id.is_empty() {
        for id in exact {
            let row: Option<Price> = sqlx::query_as(concat!(
                "SELECT ",
                price_fields!(),
                " FROM master_model_prices WHERE catalog_id = ? AND model_id = ? AND input IS NOT NULL"
            ))
            .bind(catalog_id)
            .bind(id)
            .fetch_optional(&mut *conn)
            .await?;
            if let Some(row) = row {
                return Ok(Some(row.rates()));
            }
        }
    }
    let last = stripped.rsplit('/').next().unwrap_or(stripped);
    let mut rows: Vec<Price> = sqlx::query_as(concat!(
        "SELECT ",
        price_fields!(),
        " FROM master_model_prices WHERE model_id IN (?, ?) AND input IS NOT NULL"
    ))
    .bind(stripped)
    .bind(last)
    .fetch_all(conn)
    .await?;
    rows.sort_by(|a, b| {
        let rank = |row: &Price| usize::from(!FIRST_PARTY.contains(&row.catalog_id.as_str()));
        rank(a).cmp(&rank(b)).then_with(|| a.catalog_id.cmp(&b.catalog_id))
    });
    Ok(rows.into_iter().next().map(Price::rates))
}

fn rate(value: Option<&Value>) -> Option<f64> {
    value
        .and_then(Value::as_f64)
        .filter(|rate| rate.is_finite() && (0.0..=MAX_RATE).contains(rate))
}

/// The rates for this many input tokens: the largest context tier below them, if any.
fn tier(rates: &Rates, input_tokens: u32) -> [Option<f64>; 4] {
    let bounded = |value: Option<f64>| value.filter(|rate| rate.is_finite() && (0.0..=MAX_RATE).contains(rate));
    let mut chosen = [
        bounded(rates.input),
        bounded(rates.output),
        bounded(rates.cache_read),
        bounded(rates.cache_write),
    ];
    let mut best = 0.0;
    for entry in &rates.tiers {
        let Some(size) = entry
            .get("tier")
            .and_then(|tier| tier.get("size"))
            .and_then(Value::as_f64)
            .filter(|size| size.is_finite() && *size >= 0.0)
        else {
            continue;
        };
        if f64::from(input_tokens) <= size || size <= best {
            continue;
        }
        best = size;
        for (slot, key) in chosen.iter_mut().zip(PRICE_KEYS) {
            if let Some(price) = rate(entry.get(key)) {
                *slot = Some(price);
            }
        }
    }
    chosen
}

/// USD for one call; None is unpriced (never $0). Cached tokens bill at their own rate, or
/// the input rate when that's unknown.
pub fn cost(rates: Option<&Rates>, usage: &Usage) -> Option<f64> {
    let rates = rates?;
    rates.input?;
    rates.output?;
    let [input, output, cache_read, cache_write] = tier(rates, usage.input_tokens);
    let (input, output) = (input?, output?);
    let read = cache_read.unwrap_or(input);
    let write = cache_write.unwrap_or(input);
    let cached = f64::from(usage.cache_read_tokens) + f64::from(usage.cache_write_tokens);
    let uncached = (f64::from(usage.input_tokens) - cached).max(0.0);
    let total = (uncached * input
        + f64::from(usage.cache_read_tokens) * read
        + f64::from(usage.cache_write_tokens) * write
        + f64::from(usage.output_tokens) * output)
        / 1_000_000.0;
    total.is_finite().then(|| (total * 1e10).round() / 1e10)
}

// ── models.dev ───────────────────────────────────────────────────────────────

/// Download the catalog. A failure is a 502 that names the URL, never a panic.
pub async fn fetch_catalog(http: &reqwest::Client, url: &str) -> ApiResult<Map<String, Value>> {
    let failed = |reason: String| ApiError::bad_gateway(format!("Couldn't download prices from {url}: {reason}"));
    let response = http
        .get(url)
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|error| failed(error.without_url().to_string()))?;
    if !response.status().is_success() {
        return Err(failed(format!("HTTP {}", response.status().as_u16())));
    }
    match response.json::<Value>().await {
        Ok(Value::Object(data)) => Ok(data),
        Ok(_) => Err(ApiError::bad_gateway("models.dev returned an unexpected payload.")),
        Err(error) => Err(failed(error.without_url().to_string())),
    }
}

/// The first-party catalogs (find_rates falls back to them) and every provider's own.
pub async fn catalogs_in_use(conn: &mut MySqlConnection) -> sqlx::Result<BTreeSet<String>> {
    let mut used: BTreeSet<String> = FIRST_PARTY.iter().map(|id| (*id).to_owned()).collect();
    let rows: Vec<(String, String, String)> = sqlx::query_as("SELECT kind, base_url, catalog_id FROM master_providers")
        .fetch_all(conn)
        .await?;
    for (kind, base_url, catalog_id) in rows {
        used.insert(if catalog_id.is_empty() {
            providers::default_catalog(&kind, &base_url).to_owned()
        } else {
            catalog_id
        });
    }
    used.remove("");
    Ok(used)
}

/// Catalogs in use that have no models.dev rows yet.
pub async fn missing_catalogs(conn: &mut MySqlConnection) -> sqlx::Result<BTreeSet<String>> {
    let loaded: Vec<String> =
        sqlx::query_scalar("SELECT DISTINCT catalog_id FROM master_model_prices WHERE source = 'models.dev'")
            .fetch_all(&mut *conn)
            .await?;
    let mut used = catalogs_in_use(conn).await?;
    for catalog in loaded {
        used.remove(&catalog);
    }
    Ok(used)
}

struct NewPrice {
    catalog_id: String,
    model_id: String,
    name: String,
    rates: [Option<f64>; 4],
    tiers: Option<Json<Vec<Value>>>,
    context_limit: Option<u32>,
    output_limit: Option<u32>,
    reasoning: bool,
}

fn limit(value: Option<&Value>) -> Option<u32> {
    value.and_then(Value::as_u64).and_then(|n| u32::try_from(n).ok())
}

fn clip(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}

/// A models.dev context tier, kept only with a whole-number `tier.size` and at least one rate.
fn price_tier(value: &Value) -> Option<Value> {
    let bounds = value.get("tier")?;
    let size = limit(bounds.get("size"))?;
    let mut prices = Map::new();
    for key in PRICE_KEYS {
        if let Some(price) = rate(value.get(key)) {
            prices.insert(key.into(), json!(price));
        }
    }
    if prices.is_empty() {
        return None;
    }
    let tier = match bounds.get("type").and_then(Value::as_str) {
        Some(kind) => json!({ "type": clip(kind, 40), "size": size }),
        None => json!({ "size": size }),
    };
    prices.insert("tier".into(), tier);
    Some(Value::Object(prices))
}

fn catalog_rows(data: &Map<String, Value>, catalogs: &BTreeSet<String>) -> Vec<NewPrice> {
    let mut rows = Vec::new();
    for (catalog_id, provider) in data {
        if !catalogs.contains(catalog_id) {
            continue;
        }
        let Some(models) = provider.get("models").and_then(Value::as_object) else {
            continue;
        };
        for (model_id, model) in models {
            if !model.is_object() {
                continue;
            }
            let cost = model.get("cost");
            let get = |key: &str| rate(cost.and_then(|cost| cost.get(key)));
            let tiers: Vec<Value> = cost
                .and_then(|cost| cost.get("tiers"))
                .and_then(Value::as_array)
                .map(|tiers| tiers.iter().filter_map(price_tier).collect())
                .unwrap_or_default();
            let limits = model.get("limit");
            let name = model
                .get("name")
                .and_then(Value::as_str)
                .filter(|name| !name.is_empty())
                .unwrap_or(model_id);
            rows.push(NewPrice {
                catalog_id: clip(catalog_id, 80),
                model_id: clip(model_id, 200),
                name: clip(name, 200),
                rates: [get("input"), get("output"), get("cache_read"), get("cache_write")],
                tiers: (!tiers.is_empty()).then_some(Json(tiers)),
                context_limit: limit(limits.and_then(|limits| limits.get("context"))),
                output_limit: limit(limits.and_then(|limits| limits.get("output"))),
                reasoning: model.get("reasoning").and_then(Value::as_bool).unwrap_or(false),
            });
        }
    }
    rows
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Synced {
    pub models: usize,
    pub catalogs: usize,
    pub manual_kept: usize,
}

/// Load models.dev rows for the catalogs in use, replacing the ones there; catalogs no provider
/// uses any more go. `only` loads just those catalogs and leaves the rest. Manual prices stay.
pub async fn sync(
    conn: &mut MySqlConnection,
    data: &Map<String, Value>,
    only: Option<&BTreeSet<String>>,
) -> ApiResult<Synced> {
    let catalogs = match only {
        Some(only) => only.clone(),
        None => catalogs_in_use(conn).await?,
    };
    let rows = catalog_rows(data, &catalogs);
    if rows.is_empty() && only.is_none() {
        return Err(ApiError::unprocessable(
            "The models.dev payload had none of the catalogs in use.",
        ));
    }
    let manual: BTreeSet<(String, String)> =
        sqlx::query_as("SELECT catalog_id, model_id FROM master_model_prices WHERE source = 'manual'")
            .fetch_all(&mut *conn)
            .await?
            .into_iter()
            .collect();
    match only {
        None => {
            sqlx::query("DELETE FROM master_model_prices WHERE source = 'models.dev'")
                .execute(&mut *conn)
                .await?;
        }
        Some(only) if !only.is_empty() => {
            let mut delete =
                QueryBuilder::new("DELETE FROM master_model_prices WHERE source = 'models.dev' AND catalog_id IN (");
            let mut list = delete.separated(", ");
            for catalog in only {
                list.push_bind(catalog);
            }
            delete.push(")");
            delete.build().execute(&mut *conn).await?;
        }
        Some(_) => {}
    }
    let mut seen = BTreeSet::new();
    let fresh: Vec<NewPrice> = rows
        .into_iter()
        .filter(|row| {
            let key = (row.catalog_id.clone(), row.model_id.clone());
            !manual.contains(&key) && seen.insert(key)
        })
        .collect();
    let now = Utc::now();
    for chunk in fresh.chunks(INSERT_CHUNK) {
        let mut insert = QueryBuilder::new(concat!("INSERT INTO master_model_prices (", price_fields!(), ") "));
        insert.push_values(chunk, |mut row, price| {
            row.push_bind(&price.catalog_id)
                .push_bind(&price.model_id)
                .push_bind(&price.name)
                .push_bind(price.rates[0])
                .push_bind(price.rates[1])
                .push_bind(price.rates[2])
                .push_bind(price.rates[3])
                .push_bind(&price.tiers)
                .push_bind(price.context_limit)
                .push_bind(price.output_limit)
                .push_bind(price.reasoning)
                .push_bind("models.dev")
                .push_bind(now);
        });
        insert.build().execute(&mut *conn).await?;
    }
    let catalogs: BTreeSet<&str> = fresh.iter().map(|row| row.catalog_id.as_str()).collect();
    Ok(Synced {
        models: fresh.len(),
        catalogs: catalogs.len(),
        manual_kept: manual.len(),
    })
}

/// Load the prices of catalogs that providers use but nobody loaded yet: None when none were
/// missing. Failures only log: the provider is saved either way, and Models → Sync tries again.
pub async fn load_missing(pool: &MySqlPool, http: &reqwest::Client, url: &str) -> Option<Synced> {
    let result: ApiResult<Option<Synced>> = async {
        let missing = missing_catalogs(&mut *pool.acquire().await?).await?;
        if missing.is_empty() {
            return Ok(None);
        }
        let data = fetch_catalog(http, url).await?;
        let mut tx = pool.begin().await?;
        let synced = sync(&mut tx, &data, Some(&missing)).await?;
        tx.commit().await?;
        Ok(Some(synced))
    }
    .await;
    result.unwrap_or_else(|error| {
        tracing::warn!(detail = %error.detail, "prices not loaded");
        None
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Manual {
    pub catalog_id: String,
    pub model_id: String,
    #[serde(default)]
    pub name: String,
    pub input: f64,
    pub output: f64,
    pub cache_read: Option<f64>,
    pub cache_write: Option<f64>,
}

/// A price set by hand: a models.dev sync never overwrites it.
pub async fn set_manual(conn: &mut MySqlConnection, body: &Manual) -> ApiResult<Price> {
    let catalog_id = body.catalog_id.trim();
    let model_id = body.model_id.trim();
    let name = body.name.trim();
    if catalog_id.is_empty() || catalog_id.chars().count() > 80 || model_id.is_empty() || model_id.chars().count() > 200
    {
        return Err(ApiError::unprocessable(
            "Give a catalog id (1 to 80 characters) and a model id (1 to 200).",
        ));
    }
    let valid = |rate: f64| rate.is_finite() && (0.0..=MAX_RATE).contains(&rate);
    if ![Some(body.input), Some(body.output), body.cache_read, body.cache_write]
        .into_iter()
        .flatten()
        .all(valid)
    {
        return Err(ApiError::unprocessable(
            "Prices are USD per million tokens, from 0 to 100000.",
        ));
    }
    let name = if name.is_empty() {
        model_id.to_owned()
    } else {
        clip(name, 200)
    };
    sqlx::query("DELETE FROM master_model_prices WHERE catalog_id = ? AND model_id = ?")
        .bind(catalog_id)
        .bind(model_id)
        .execute(&mut *conn)
        .await?;
    sqlx::query(concat!(
        "INSERT INTO master_model_prices (",
        price_fields!(),
        ") VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, FALSE, 'manual', ?)"
    ))
    .bind(catalog_id)
    .bind(model_id)
    .bind(name)
    .bind(body.input)
    .bind(body.output)
    .bind(body.cache_read)
    .bind(body.cache_write)
    .bind(Utc::now())
    .execute(&mut *conn)
    .await?;
    Ok(sqlx::query_as(concat!(
        "SELECT ",
        price_fields!(),
        " FROM master_model_prices WHERE catalog_id = ? AND model_id = ?"
    ))
    .bind(catalog_id)
    .bind(model_id)
    .fetch_one(conn)
    .await?)
}

#[derive(Debug, Serialize, FromRow)]
pub struct CatalogSummary {
    pub models: i64,
    pub catalogs: i64,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize, FromRow)]
pub struct Catalog {
    pub catalog_id: String,
    pub models: i64,
}

#[derive(Debug, Serialize)]
pub struct Listing {
    pub summary: CatalogSummary,
    pub catalogs: Vec<Catalog>,
    pub models: Vec<Price>,
}

/// The Models page: totals, the catalogs, and the prices matching a search.
pub async fn search(conn: &mut MySqlConnection, catalog: &str, query: &str, limit: u32) -> ApiResult<Listing> {
    let summary = sqlx::query_as(
        "SELECT COUNT(*) AS models, COUNT(DISTINCT catalog_id) AS catalogs, MAX(updated_at) AS updated_at \
         FROM master_model_prices",
    )
    .fetch_one(&mut *conn)
    .await?;
    let catalogs = sqlx::query_as(
        "SELECT catalog_id, COUNT(*) AS models FROM master_model_prices GROUP BY catalog_id ORDER BY catalog_id",
    )
    .fetch_all(&mut *conn)
    .await?;
    let needle = (!query.trim().is_empty()).then(|| {
        let escaped = query
            .trim()
            .to_lowercase()
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        format!("%{escaped}%")
    });
    let catalog = (!catalog.is_empty()).then_some(catalog);
    let models = sqlx::query_as(concat!(
        "SELECT ",
        price_fields!(),
        " FROM master_model_prices \
         WHERE (? IS NULL OR catalog_id = ?) AND (? IS NULL OR LOWER(model_id) LIKE ? OR LOWER(name) LIKE ?) \
         ORDER BY catalog_id, model_id LIMIT ?"
    ))
    .bind(catalog)
    .bind(catalog)
    .bind(&needle)
    .bind(&needle)
    .bind(&needle)
    .bind(limit.clamp(1, 500))
    .fetch_all(conn)
    .await?;
    Ok(Listing {
        summary,
        catalogs,
        models,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rates(input: Option<f64>, output: Option<f64>) -> Rates {
        Rates {
            catalog_id: "openai".into(),
            model_id: "m".into(),
            input,
            output,
            cache_read: Some(0.5),
            cache_write: None,
            tiers: vec![],
            source: "models.dev".into(),
            output_limit: None,
        }
    }

    #[test]
    fn cached_input_is_priced_at_the_cache_rate() {
        let usage = Usage {
            input_tokens: 1_000_000,
            output_tokens: 500_000,
            cache_read_tokens: 400_000,
            cache_write_tokens: 0,
        };
        let cost = cost(Some(&rates(Some(2.0), Some(8.0))), &usage).unwrap();
        assert!((cost - (0.6 * 2.0 + 0.4 * 0.5 + 0.5 * 8.0)).abs() < 1e-9);
    }

    #[test]
    fn calls_without_both_rates_are_unpriced() {
        let usage = Usage {
            input_tokens: 10,
            output_tokens: 10,
            ..Usage::default()
        };
        assert_eq!(cost(Some(&rates(Some(1.0), None)), &usage), None);
        assert_eq!(cost(None, &usage), None);
    }

    #[test]
    fn long_inputs_use_their_context_tier() {
        let mut tiered = rates(Some(1.0), Some(2.0));
        tiered.tiers = vec![json!({ "input": 3.0, "tier": { "size": 200_000 } })];
        let small = Usage {
            input_tokens: 1_000,
            ..Usage::default()
        };
        let large = Usage {
            input_tokens: 1_000_000,
            ..Usage::default()
        };
        assert!((cost(Some(&tiered), &small).unwrap() - 0.001).abs() < 1e-12);
        assert!((cost(Some(&tiered), &large).unwrap() - 3.0).abs() < 1e-9);
    }

    #[test]
    fn catalog_rows_keep_only_valid_rates() {
        let data = json!({
            "openai": { "models": {
                "gpt-x": { "name": "GPT X", "cost": { "input": 1.25, "output": 10, "cache_read": -1,
                    "tiers": [{ "input": 2.5, "tier": { "size": 272000 } }, { "tier": { "size": 5 } }] },
                    "limit": { "context": 400000, "output": 128000 }, "reasoning": true }
            } },
            "unused": { "models": { "x": { "cost": { "input": 1, "output": 1 } } } }
        });
        let rows = catalog_rows(data.as_object().unwrap(), &BTreeSet::from(["openai".to_owned()]));
        assert_eq!(rows.len(), 1);
        let row = &rows[0];
        assert_eq!(row.rates, [Some(1.25), Some(10.0), None, None]);
        assert_eq!(row.tiers.as_ref().unwrap().0.len(), 1);
        assert_eq!(
            (row.context_limit, row.output_limit, row.reasoning),
            (Some(400_000), Some(128_000), true)
        );
    }

    #[test]
    fn bedrock_profiles_price_as_the_model() {
        assert_eq!(without_profile("us.anthropic.claude-x"), "anthropic.claude-x");
        assert_eq!(without_profile("gpt-5.4"), "gpt-5.4");
    }
}
