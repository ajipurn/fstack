//! Provider connections (Configure → Providers). Keys are encrypted at rest and never
//! returned: the API shows only whether one is set and a hint. A stored key is only ever
//! sent to the endpoint it was saved for, so an edit can't point it at another server.

use std::sync::LazyLock;

use chrono::{DateTime, Utc};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sqlx::types::Json;
use sqlx::{FromRow, MySqlConnection};

use crate::crypto::{self, Cipher};
use crate::db;
use crate::error::{ApiError, ApiResult, is_duplicate};
use crate::llm::{Connection, ModelList};

pub const KINDS: [&str; 4] = ["openai", "anthropic", "bedrock", "google"];

fn pattern(text: &str) -> Regex {
    Regex::new(text).expect("a valid pattern")
}

// Endpoints that are "openai" or "anthropic" providers at a URL of a known shape.
static WORKERS_AI_URL: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"(?i)^(https://api\.cloudflare\.com/client/v4/accounts/[0-9a-f]{32}/ai)/v1$"));
static FOUNDRY_OPENAI_URL: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?i)^(https://[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.(?:openai\.azure\.com|services\.ai\.azure\.com))/openai/v1$",
    )
});
static FOUNDRY_CLAUDE_URL: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r"(?i)^(https://[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.services\.ai\.azure\.com)/anthropic$")
});
static AZURE_AI_HOST: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"(?i)^https?://[^/]+\.(?:openai|services\.ai|cognitiveservices)\.azure\.com(?:/|$)"));
static BASE_URL: LazyLock<Regex> = LazyLock::new(|| pattern(r"^https?://[^\s/?#@]+(?:/[^\s?#]*)?$"));
static API_SUFFIX: LazyLock<Regex> = LazyLock::new(|| pattern(r"/(?:chat/completions|responses|messages)$"));
static CLOUDFLARE: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)^https?://api\.cloudflare\.com(?:/|$)"));
static AWS_REGION: LazyLock<Regex> = LazyLock::new(|| pattern(r"^[a-z]{2}(?:-[a-z]+)+-\d$"));

/// `https://<resource>.<host>` of a Microsoft Foundry provider.
pub fn foundry_root(kind: &str, base_url: &str) -> Option<String> {
    let url = match kind {
        "openai" => &*FOUNDRY_OPENAI_URL,
        "anthropic" => &*FOUNDRY_CLAUDE_URL,
        _ => return None,
    };
    url.captures(base_url).map(|captures| captures[1].to_owned())
}

/// The account's Workers AI root (`…/accounts/<id>/ai`), for its model search.
pub fn workers_ai_root(kind: &str, base_url: &str) -> Option<String> {
    (kind == "openai")
        .then(|| WORKERS_AI_URL.captures(base_url))
        .flatten()
        .map(|captures| captures[1].to_owned())
}

/// The models.dev catalog of a provider whose `catalog_id` is blank.
pub fn default_catalog(kind: &str, base_url: &str) -> &'static str {
    if workers_ai_root(kind, base_url).is_some() {
        return "cloudflare-workers-ai";
    }
    if foundry_root(kind, base_url).is_some() {
        return "azure";
    }
    match kind {
        "openai" => "openai",
        "anthropic" => "anthropic",
        "bedrock" => "amazon-bedrock",
        "google" => "google",
        _ => "",
    }
}

#[derive(FromRow)]
pub struct Row {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub protocol: String,
    pub base_url: String,
    pub region: String,
    pub catalog_id: String,
    pub models: Json<Vec<String>>,
    pub encrypted_secret: String,
    pub secret_hint: String,
    pub enabled: bool,
    pub revision: u32,
    pub last_tested_at: Option<DateTime<Utc>>,
    pub last_test_ok: Option<bool>,
    pub last_test_ms: Option<u32>,
    pub last_test_message: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// A provider as the API shows it: never the key.
#[derive(Debug, Serialize)]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub protocol: String,
    pub base_url: String,
    pub region: String,
    /// Resolved: the kind's catalog when the row leaves it blank.
    pub catalog_id: String,
    pub models: Vec<String>,
    pub enabled: bool,
    pub revision: u32,
    pub secret_configured: bool,
    pub secret_hint: String,
    pub last_tested_at: Option<DateTime<Utc>>,
    pub last_test_ok: Option<bool>,
    pub last_test_ms: Option<u32>,
    pub last_test_message: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl Row {
    pub fn catalog(&self) -> String {
        if self.catalog_id.is_empty() {
            default_catalog(&self.kind, &self.base_url).to_owned()
        } else {
            self.catalog_id.clone()
        }
    }

    pub fn public(self) -> Provider {
        Provider {
            catalog_id: self.catalog(),
            id: self.id,
            name: self.name,
            kind: self.kind,
            protocol: self.protocol,
            base_url: self.base_url,
            region: self.region,
            models: self.models.0,
            enabled: self.enabled,
            revision: self.revision,
            secret_configured: !self.encrypted_secret.is_empty(),
            secret_hint: self.secret_hint,
            last_tested_at: self.last_tested_at,
            last_test_ok: self.last_test_ok,
            last_test_ms: self.last_test_ms,
            last_test_message: self.last_test_message,
            created_at: self.created_at,
            updated_at: self.updated_at,
        }
    }

    /// The connection with the stored key decrypted, for one call or test.
    pub fn connection(&self, cipher: &Cipher) -> ApiResult<Connection> {
        Ok(Connection {
            provider_id: Some(self.id.clone()),
            name: self.name.clone(),
            kind: self.kind.clone(),
            protocol: self.protocol.clone(),
            base_url: self.base_url.clone(),
            region: self.region.clone(),
            catalog_id: self.catalog(),
            api_key: secret(cipher, &self.id, &self.encrypted_secret)?,
        })
    }
}

/// The key JSON the other templates store too: `{"api_key": "…"}`.
#[derive(Serialize, Deserialize)]
struct Secret {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    api_key: Option<String>,
}

fn secret(cipher: &Cipher, id: &str, blob: &str) -> ApiResult<Option<String>> {
    if blob.is_empty() {
        return Ok(None);
    }
    let plain = cipher.decrypt(blob, id)?;
    Ok(serde_json::from_str::<Secret>(&plain)
        .ok()
        .and_then(|secret| secret.api_key))
}

macro_rules! fields {
    () => {
        "id, name, kind, protocol, base_url, region, catalog_id, models, encrypted_secret, \
     secret_hint, enabled, revision, last_tested_at, last_test_ok, last_test_ms, last_test_message, \
     created_at, updated_at"
    };
}

pub async fn row(conn: &mut MySqlConnection, id: &str) -> ApiResult<Row> {
    sqlx::query_as(concat!("SELECT ", fields!(), " FROM master_providers WHERE id = ?"))
        .bind(id)
        .fetch_optional(conn)
        .await?
        .ok_or_else(|| ApiError::missing("Provider not found."))
}

/// A provider by id or by name (what a script calling the API usually knows).
pub async fn find(conn: &mut MySqlConnection, reference: &str) -> ApiResult<Option<Row>> {
    Ok(sqlx::query_as(concat!(
        "SELECT ",
        fields!(),
        " FROM master_providers WHERE id = ? OR name = ? LIMIT 1"
    ))
    .bind(reference)
    .bind(reference)
    .fetch_optional(conn)
    .await?)
}

pub async fn list(conn: &mut MySqlConnection) -> ApiResult<Vec<Provider>> {
    let rows: Vec<Row> = sqlx::query_as(concat!("SELECT ", fields!(), " FROM master_providers ORDER BY name"))
        .fetch_all(conn)
        .await?;
    Ok(rows.into_iter().map(Row::public).collect())
}

/// What the dashboard sends to add, edit or test a provider. Blank key fields keep the
/// stored key; `revision` (edits) and `provider_id`/`model` (tests) only where they apply.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Input {
    pub name: String,
    pub kind: String,
    #[serde(default)]
    pub protocol: Option<String>,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub region: String,
    #[serde(default)]
    pub catalog_id: String,
    #[serde(default)]
    pub models: Vec<String>,
    #[serde(default = "enabled")]
    pub enabled: bool,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub revision: Option<u32>,
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
}

fn enabled() -> bool {
    true
}

/// An Input that passed the rules its kind's endpoint needs.
pub struct Checked {
    pub name: String,
    pub kind: String,
    pub protocol: String,
    pub base_url: String,
    pub region: String,
    pub catalog_id: String,
    pub models: Vec<String>,
    pub enabled: bool,
    pub api_key: Option<String>,
}

impl Input {
    pub fn check(self) -> ApiResult<Checked> {
        let fail = |message: &str| Err(ApiError::unprocessable(message));
        let name = self.name.trim().to_owned();
        if name.is_empty() || name.chars().count() > 160 {
            return fail("Name the provider (at most 160 characters).");
        }
        if !KINDS.contains(&self.kind.as_str()) {
            return fail("The kind must be openai, anthropic, bedrock or google.");
        }
        let protocol = match (self.kind.as_str(), self.protocol.as_deref()) {
            ("openai", Some("responses")) => "responses",
            (_, None | Some("chat" | "responses")) => "chat",
            _ => return fail("The protocol must be chat or responses."),
        };
        let mut base_url = self.base_url.trim().trim_end_matches('/').to_owned();
        // Bedrock's region, or Bedrock Mantle's: its OpenAI-compatible URL carries it.
        let keeps_region = self.kind == "bedrock" || base_url.contains("://bedrock-mantle.");
        if self.kind == "bedrock" || self.kind == "google" {
            // Bedrock's endpoint follows the region; Gemini's is Google's.
            base_url.clear();
        }
        if !base_url.is_empty() {
            if base_url.chars().count() > 500 || !BASE_URL.is_match(&base_url) {
                return fail("The base URL must be an http(s) URL without credentials, a query or a fragment.");
            }
            if API_SUFFIX.is_match(&base_url) {
                return fail("Use the API root as the base URL, such as https://api.openai.com/v1.");
            }
            if self.kind == "openai" && CLOUDFLARE.is_match(&base_url) && !WORKERS_AI_URL.is_match(&base_url) {
                return fail(
                    "Workers AI's base URL is https://api.cloudflare.com/client/v4/accounts/<account id>/ai/v1, \
                     with your 32-character account id.",
                );
            }
            if AZURE_AI_HOST.is_match(&base_url) {
                if self.kind == "openai" && !FOUNDRY_OPENAI_URL.is_match(&base_url) {
                    return fail(
                        "Microsoft Foundry's base URL is https://<resource>.openai.azure.com/openai/v1, \
                         with your resource name.",
                    );
                }
                if self.kind == "anthropic" && !FOUNDRY_CLAUDE_URL.is_match(&base_url) {
                    return fail(
                        "Claude in Microsoft Foundry is at https://<resource>.services.ai.azure.com/anthropic, \
                         with your resource name.",
                    );
                }
            }
        }
        let region = self.region.trim().to_owned();
        if region.chars().count() > 60 {
            return fail("The region must be at most 60 characters.");
        }
        if self.kind == "bedrock" && !AWS_REGION.is_match(&region) {
            return fail("Bedrock needs an AWS region such as us-east-1.");
        }
        let catalog_id = self.catalog_id.trim().to_owned();
        if catalog_id.chars().count() > 80 {
            return fail("The pricing catalog must be at most 80 characters.");
        }
        let mut models: Vec<String> = Vec::new();
        for model in self.models {
            let model = model.trim().to_owned();
            if model.chars().count() > 200 {
                return fail("Model ids must be at most 200 characters.");
            }
            if !model.is_empty() && !models.contains(&model) {
                models.push(model);
            }
        }
        if models.len() > 2000 {
            return fail("A provider lists at most 2000 models.");
        }
        let api_key = self.api_key.trim().to_owned();
        if api_key.chars().count() > 4000 {
            return fail("The API key must be at most 4000 characters.");
        }
        Ok(Checked {
            name,
            kind: self.kind,
            protocol: protocol.to_owned(),
            base_url,
            region: if keeps_region { region } else { String::new() },
            catalog_id,
            models,
            enabled: self.enabled,
            api_key: (!api_key.is_empty()).then_some(api_key),
        })
    }
}

impl Checked {
    /// The stored key goes only to the kind and base URL it was saved for.
    fn keep_secret_for(&self, row: &Row) -> ApiResult<()> {
        if self.api_key.is_none()
            && !row.encrypted_secret.is_empty()
            && (row.kind != self.kind || row.base_url != self.base_url)
        {
            return Err(ApiError::unprocessable(
                "Re-enter the API key when changing the provider kind or base URL.",
            ));
        }
        Ok(())
    }

    fn sealed(&self, cipher: &Cipher, id: &str) -> Option<(String, String)> {
        let key = self.api_key.as_ref()?;
        let plain = serde_json::to_string(&Secret {
            api_key: Some(key.clone()),
        })
        .expect("a secret serializes");
        Some((cipher.encrypt(&plain, id), crypto::hint(key)))
    }

    fn connection(&self, id: Option<String>, api_key: Option<String>) -> Connection {
        Connection {
            provider_id: id,
            name: self.name.clone(),
            kind: self.kind.clone(),
            protocol: self.protocol.clone(),
            base_url: self.base_url.clone(),
            region: self.region.clone(),
            catalog_id: if self.catalog_id.is_empty() {
                default_catalog(&self.kind, &self.base_url).to_owned()
            } else {
                self.catalog_id.clone()
            },
            api_key,
        }
    }
}

const DUPLICATE: &str = "A provider with this name already exists.";

pub async fn create(conn: &mut MySqlConnection, cipher: &Cipher, body: Checked) -> ApiResult<Provider> {
    let id = db::new_id();
    let (secret, hint) = body.sealed(cipher, &id).unwrap_or_default();
    let now = Utc::now();
    let inserted = sqlx::query(
        "INSERT INTO master_providers (id, name, kind, protocol, base_url, region, catalog_id, models, \
         encrypted_secret, secret_hint, enabled, revision, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
    )
    .bind(&id)
    .bind(&body.name)
    .bind(&body.kind)
    .bind(&body.protocol)
    .bind(&body.base_url)
    .bind(&body.region)
    .bind(&body.catalog_id)
    .bind(Json(&body.models))
    .bind(secret)
    .bind(hint)
    .bind(body.enabled)
    .bind(now)
    .bind(now)
    .execute(&mut *conn)
    .await;
    match inserted {
        Err(error) if is_duplicate(&error) => return Err(ApiError::conflict(DUPLICATE)),
        other => other?,
    };
    Ok(row(conn, &id).await?.public())
}

pub async fn update(
    conn: &mut MySqlConnection,
    cipher: &Cipher,
    id: &str,
    revision: u32,
    body: Checked,
) -> ApiResult<Provider> {
    let current = row(conn, id).await?;
    let stale = "Someone else changed this provider. Reload and try again.";
    if current.revision != revision {
        return Err(ApiError::conflict(stale));
    }
    body.keep_secret_for(&current)?;
    let sealed = body.sealed(cipher, id);
    // A changed endpoint or key makes the last test stale.
    let changed = sealed.is_some()
        || current.kind != body.kind
        || current.protocol != body.protocol
        || current.base_url != body.base_url
        || current.region != body.region;
    let (secret, hint) = sealed.unwrap_or((current.encrypted_secret, current.secret_hint));
    let updated = sqlx::query(
        "UPDATE master_providers SET name = ?, kind = ?, protocol = ?, base_url = ?, region = ?, catalog_id = ?, \
         models = ?, encrypted_secret = ?, secret_hint = ?, enabled = ?, revision = revision + 1, updated_at = ?, \
         last_test_ok = IF(?, NULL, last_test_ok), last_tested_at = IF(?, NULL, last_tested_at) \
         WHERE id = ? AND revision = ?",
    )
    .bind(&body.name)
    .bind(&body.kind)
    .bind(&body.protocol)
    .bind(&body.base_url)
    .bind(&body.region)
    .bind(&body.catalog_id)
    .bind(Json(&body.models))
    .bind(secret)
    .bind(hint)
    .bind(body.enabled)
    .bind(Utc::now())
    .bind(changed)
    .bind(changed)
    .bind(id)
    .bind(revision)
    .execute(&mut *conn)
    .await;
    match updated {
        Err(error) if is_duplicate(&error) => return Err(ApiError::conflict(DUPLICATE)),
        // Another save between the read and this write moved the revision on.
        Ok(done) if done.rows_affected() == 0 => return Err(ApiError::conflict(stale)),
        other => other?,
    };
    Ok(row(conn, id).await?.public())
}

/// Call history keeps the provider's name: calls don't reference the row.
pub async fn delete(conn: &mut MySqlConnection, id: &str) -> ApiResult<()> {
    row(conn, id).await?;
    sqlx::query("DELETE FROM master_providers WHERE id = ?")
        .bind(id)
        .execute(conn)
        .await?;
    Ok(())
}

/// The connection to test: a saved provider's (with its stored key, unless one is typed in)
/// or a draft's. The provider itself is called outside any transaction.
pub async fn probe_connection(
    conn: &mut MySqlConnection,
    cipher: &Cipher,
    provider_id: Option<&str>,
    body: &Checked,
) -> ApiResult<Connection> {
    let stored = match provider_id.filter(|id| !id.is_empty()) {
        Some(id) => Some(row(conn, id).await?),
        None => None,
    };
    let api_key = match (&body.api_key, &stored) {
        (Some(key), _) => Some(key.clone()),
        (None, Some(stored)) => {
            body.keep_secret_for(stored)?;
            secret(cipher, &stored.id, &stored.encrypted_secret)?
        }
        (None, None) => None,
    };
    Ok(body.connection(stored.map(|row| row.id), api_key))
}

/// A connection test's answer: a failed test is still a 200, with `ok: false`.
#[derive(Debug, Serialize)]
pub struct Probe {
    pub ok: bool,
    pub latency_ms: u32,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub models: Option<Vec<String>>,
}

impl Probe {
    pub fn from_list(listed: Result<ModelList, String>) -> Self {
        match listed {
            Ok(list) => {
                let count = list.models.len();
                let noun = if list.deployments { "deployment" } else { "model" };
                let listed = match (count, list.deployments) {
                    (0, true) => "no deployments entered".to_owned(),
                    (0, false) => "no models listed".to_owned(),
                    (1, _) => format!("1 {noun}"),
                    (n, _) => format!("{n} {noun}s"),
                };
                Self {
                    ok: true,
                    latency_ms: list.latency_ms,
                    message: format!("Connected · {listed} · {} ms", list.latency_ms),
                    models: Some(list.models),
                }
            }
            Err(message) => Self {
                ok: false,
                latency_ms: 0,
                message,
                models: None,
            },
        }
    }
}

/// Record the test; a successful one also refreshes the model list. Neither is an edit of
/// the connection, so the revision stays (an editor opened before can still save).
pub async fn save_probe(conn: &mut MySqlConnection, id: &str, probe: &Probe) -> ApiResult<()> {
    sqlx::query(
        "UPDATE master_providers SET last_tested_at = ?, last_test_ok = ?, last_test_ms = ?, last_test_message = ?, \
         models = COALESCE(?, models) WHERE id = ?",
    )
    .bind(Utc::now())
    .bind(probe.ok)
    .bind(probe.latency_ms)
    .bind(crate::llm::truncate(&probe.message, 480))
    .bind(probe.models.as_ref().map(Json))
    .bind(id)
    .execute(conn)
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(kind: &str, base_url: &str) -> Input {
        Input {
            name: " Test ".into(),
            kind: kind.into(),
            protocol: None,
            base_url: base_url.into(),
            region: String::new(),
            catalog_id: String::new(),
            models: vec![" a ".into(), "a".into(), String::new(), "b".into()],
            enabled: true,
            api_key: String::new(),
            revision: None,
            provider_id: None,
            model: None,
        }
    }

    #[test]
    fn inputs_are_normalised() {
        let checked = input("openai", "https://example.test/v1/").check().unwrap();
        assert_eq!(checked.name, "Test");
        assert_eq!(checked.base_url, "https://example.test/v1");
        assert_eq!(checked.models, ["a", "b"]);
        assert_eq!(checked.protocol, "chat");
        assert_eq!(checked.api_key, None);
    }

    #[test]
    fn endpoints_must_have_their_shape() {
        assert!(
            input("openai", "https://api.openai.com/v1/chat/completions")
                .check()
                .is_err()
        );
        assert!(input("openai", "https://user:pw@example.test/v1").check().is_err());
        assert!(
            input("openai", "https://api.cloudflare.com/client/v4/accounts/x/ai/v1")
                .check()
                .is_err()
        );
        let workers = format!("https://api.cloudflare.com/client/v4/accounts/{}/ai/v1", "a".repeat(32));
        assert!(input("openai", &workers).check().is_ok());
        assert!(input("openai", "https://res.openai.azure.com/").check().is_err());
        assert!(
            input("openai", "https://res.openai.azure.com/openai/v1")
                .check()
                .is_ok()
        );
        assert!(
            input("anthropic", "https://res.services.ai.azure.com/anthropic")
                .check()
                .is_ok()
        );
        assert!(input("bedrock", "").check().is_err(), "Bedrock needs a region");
        let mut bedrock = input("bedrock", "https://ignored.test");
        bedrock.region = "eu-west-1".into();
        let bedrock = bedrock.check().unwrap();
        assert_eq!((bedrock.base_url.as_str(), bedrock.region.as_str()), ("", "eu-west-1"));
        assert!(input("mystery", "").check().is_err());
    }

    #[test]
    fn catalogs_follow_the_endpoint() {
        let workers = format!("https://api.cloudflare.com/client/v4/accounts/{}/ai/v1", "a".repeat(32));
        assert_eq!(default_catalog("openai", &workers), "cloudflare-workers-ai");
        assert_eq!(
            default_catalog("openai", "https://res.openai.azure.com/openai/v1"),
            "azure"
        );
        assert_eq!(default_catalog("anthropic", ""), "anthropic");
        assert_eq!(default_catalog("bedrock", ""), "amazon-bedrock");
        assert_eq!(
            foundry_root("anthropic", "https://res.services.ai.azure.com/anthropic").as_deref(),
            Some("https://res.services.ai.azure.com")
        );
        assert!(workers_ai_root("openai", &workers).unwrap().ends_with("/ai"));
    }
}
