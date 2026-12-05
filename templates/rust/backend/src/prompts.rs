//! Versioned prompts. A prompt has numbered versions: at most one `draft` (editable,
//! autosaved), any number of `published` ones (immutable, stamped with a SHA-256 digest) and
//! `retired` ones. The prompt's `active_version_id` is what runs use; rolling back is pointing
//! it at an older published version. Every model call records the version and its digest.
//! `backend/prompts/*.md` seeds prompts (`migrate`); a changed file becomes a draft to review.

use std::collections::HashMap;
use std::path::Path;
use std::sync::LazyLock;

use chrono::{DateTime, Utc};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::types::Json;
use sqlx::{FromRow, MySqlConnection};

use crate::db;
use crate::error::{ApiError, ApiResult, is_duplicate};

/// The agent's instructions: its system text, and `{{question}}` in the user template.
pub const AGENT: &str = "agent";

// ── templates: {{variable}} placeholders, lowercase, digits and underscores ──

static PLACEHOLDER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\{\{\s*([a-z][a-z0-9_]{0,59})\s*\}\}").expect("a valid pattern"));

/// The variables of the templates, in first-seen order.
pub fn placeholders(templates: &[&str]) -> Vec<String> {
    let mut seen = Vec::new();
    for template in templates {
        for capture in PLACEHOLDER.captures_iter(template) {
            let name = capture[1].to_owned();
            if !seen.contains(&name) {
                seen.push(name);
            }
        }
    }
    seen
}

/// Stray braces such as `{{ Name }}` or `{{x` would silently not render.
pub fn check_template(template: &str) -> Result<(), String> {
    let rest = PLACEHOLDER.replace_all(template, "");
    if rest.contains("{{") || rest.contains("}}") {
        return Err("Placeholders must look like {{variable_name}} (lowercase, digits, underscores).".into());
    }
    Ok(())
}

/// Fill the placeholders; one without a value renders empty.
pub fn render(template: &str, variables: &HashMap<&str, &str>) -> String {
    PLACEHOLDER
        .replace_all(template, |capture: &regex::Captures| {
            variables.get(&capture[1]).copied().unwrap_or_default().to_owned()
        })
        .into_owned()
}

/// SHA-256 of the version's text, over the same bytes as the other templates hash (compact
/// JSON, non-ASCII kept as is), so one prompt text has one digest in all of them.
pub fn digest(system: &str, user_template: &str) -> String {
    #[derive(Serialize)]
    struct Text<'a> {
        system: &'a str,
        user_template: &'a str,
    }
    let json = serde_json::to_string(&Text { system, user_template }).expect("strings serialize");
    Sha256::digest(json.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn checked(templates: &[&str]) -> ApiResult<()> {
    templates
        .iter()
        .try_for_each(|template| check_template(template))
        .map_err(ApiError::unprocessable)
}

// ── rows ─────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Version {
    pub id: String,
    pub prompt_key: String,
    pub version: u32,
    pub status: String,
    pub system: String,
    pub user_template: String,
    pub variables: Json<Vec<String>>,
    pub note: String,
    pub source: String,
    pub digest: String,
    pub revision: u32,
    pub created_by: Option<String>,
    pub created_at: DateTime<Utc>,
    pub published_at: Option<DateTime<Utc>>,
    /// How many model calls used it.
    pub call_count: i64,
}

macro_rules! version_fields {
    () => {
        "v.id, v.prompt_key, v.version, v.status, v.`system`, v.user_template, v.variables, \
     v.note, v.source, v.digest, v.revision, v.created_by, v.created_at, v.published_at, \
     (SELECT COUNT(*) FROM trans_llm_calls c WHERE c.prompt_version_id = v.id) AS call_count"
    };
}

#[derive(Debug, Serialize, FromRow)]
pub struct Summary {
    pub key: String,
    pub name: String,
    pub description: String,
    pub active_version_id: Option<String>,
    pub revision: u32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub active_version: Option<u32>,
    pub active_digest: Option<String>,
    pub published_count: i64,
    pub has_draft: bool,
}

macro_rules! summary_fields {
    () => {
        "p.`key`, p.name, p.description, p.active_version_id, p.revision, p.created_at, \
     p.updated_at, a.version AS active_version, a.digest AS active_digest, \
     (SELECT COUNT(*) FROM master_prompt_versions n WHERE n.prompt_key = p.`key` AND n.status <> 'draft') AS published_count, \
     EXISTS (SELECT 1 FROM master_prompt_versions d WHERE d.prompt_key = p.`key` AND d.status = 'draft') AS has_draft \
     FROM master_prompts p LEFT JOIN master_prompt_versions a ON a.id = p.active_version_id"
    };
}

#[derive(Debug, Serialize)]
pub struct Detail {
    #[serde(flatten)]
    pub summary: Summary,
    /// Newest first.
    pub versions: Vec<Version>,
}

#[derive(FromRow)]
struct PromptRow {
    active_version_id: Option<String>,
}

async fn prompt_row(conn: &mut MySqlConnection, key: &str) -> ApiResult<PromptRow> {
    sqlx::query_as("SELECT active_version_id FROM master_prompts WHERE `key` = ?")
        .bind(key)
        .fetch_optional(conn)
        .await?
        .ok_or_else(|| ApiError::missing(format!("Prompt '{key}' not found.")))
}

pub async fn list(conn: &mut MySqlConnection) -> ApiResult<Vec<Summary>> {
    Ok(
        sqlx::query_as(concat!("SELECT ", summary_fields!(), " ORDER BY p.name"))
            .fetch_all(conn)
            .await?,
    )
}

pub async fn get(conn: &mut MySqlConnection, key: &str) -> ApiResult<Detail> {
    let summary: Summary = sqlx::query_as(concat!("SELECT ", summary_fields!(), " WHERE p.`key` = ?"))
        .bind(key)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or_else(|| ApiError::missing(format!("Prompt '{key}' not found.")))?;
    let versions = sqlx::query_as(concat!(
        "SELECT ",
        version_fields!(),
        " FROM master_prompt_versions v WHERE v.prompt_key = ? ORDER BY v.version DESC"
    ))
    .bind(key)
    .fetch_all(conn)
    .await?;
    Ok(Detail { summary, versions })
}

async fn version_by_id(conn: &mut MySqlConnection, key: &str, id: &str) -> ApiResult<Option<Version>> {
    Ok(sqlx::query_as(concat!(
        "SELECT ",
        version_fields!(),
        " FROM master_prompt_versions v WHERE v.id = ? AND v.prompt_key = ?"
    ))
    .bind(id)
    .bind(key)
    .fetch_optional(conn)
    .await?)
}

async fn draft_of(conn: &mut MySqlConnection, key: &str) -> ApiResult<Option<Version>> {
    Ok(sqlx::query_as(concat!(
        "SELECT ",
        version_fields!(),
        " FROM master_prompt_versions v WHERE v.prompt_key = ? AND v.status = 'draft'"
    ))
    .bind(key)
    .fetch_optional(conn)
    .await?)
}

/// The version runs of `key` use: its active one.
pub async fn active_version(conn: &mut MySqlConnection, key: &str) -> ApiResult<Option<Version>> {
    let prompt = match prompt_row(conn, key).await {
        Ok(prompt) => prompt,
        Err(error) if error.status == axum::http::StatusCode::NOT_FOUND => return Ok(None),
        Err(error) => return Err(error),
    };
    match prompt.active_version_id {
        Some(id) => version_by_id(conn, key, &id).await,
        None => Ok(None),
    }
}

/// A version by id, whatever its prompt: the one a run was queued with.
pub async fn version(conn: &mut MySqlConnection, id: &str) -> ApiResult<Option<Version>> {
    Ok(sqlx::query_as(concat!(
        "SELECT ",
        version_fields!(),
        " FROM master_prompt_versions v WHERE v.id = ?"
    ))
    .bind(id)
    .fetch_optional(conn)
    .await?)
}

struct NewVersion<'a> {
    system: &'a str,
    user_template: &'a str,
    note: &'a str,
    status: &'a str,
    source: &'a str,
    actor: Option<&'a str>,
}

async fn insert_version(conn: &mut MySqlConnection, key: &str, new: NewVersion<'_>) -> sqlx::Result<String> {
    let id = db::new_id();
    let now = Utc::now();
    let next: u32 = sqlx::query_scalar(
        "SELECT CAST(COALESCE(MAX(version), 0) + 1 AS UNSIGNED) FROM master_prompt_versions WHERE prompt_key = ?",
    )
    .bind(key)
    .fetch_one(&mut *conn)
    .await
    .map(|next: u64| u32::try_from(next).unwrap_or(u32::MAX))?;
    let variables = Json(placeholders(&[new.system, new.user_template]));
    sqlx::query(
        "INSERT INTO master_prompt_versions (id, prompt_key, version, status, `system`, user_template, variables, \
         note, source, digest, revision, created_by, created_at, published_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)",
    )
    .bind(&id)
    .bind(key)
    .bind(next)
    .bind(new.status)
    .bind(new.system)
    .bind(new.user_template)
    .bind(variables)
    .bind(new.note)
    .bind(new.source)
    .bind(digest(new.system, new.user_template))
    .bind(new.actor)
    .bind(now)
    .bind((new.status == "published").then_some(now))
    .execute(conn)
    .await?;
    Ok(id)
}

async fn activate_version(conn: &mut MySqlConnection, key: &str, version_id: &str) -> sqlx::Result<()> {
    sqlx::query(
        "UPDATE master_prompts SET active_version_id = ?, revision = revision + 1, updated_at = ? WHERE `key` = ?",
    )
    .bind(version_id)
    .bind(Utc::now())
    .bind(key)
    .execute(conn)
    .await?;
    Ok(())
}

// ── edits ────────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Create {
    pub key: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub system: String,
    #[serde(default)]
    pub user_template: String,
    #[serde(default)]
    pub note: String,
}

static KEY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-z][a-z0-9_-]{0,79}$").expect("a valid pattern"));

fn field(value: &str, name: &str, min: usize, max: usize) -> ApiResult<String> {
    let value = value.trim();
    let count = value.chars().count();
    if count < min || count > max {
        return Err(ApiError::unprocessable(if min > 0 {
            format!("The {name} must be {min} to {max} characters.")
        } else {
            format!("The {name} must be at most {max} characters.")
        }));
    }
    Ok(value.to_owned())
}

/// A new prompt starts as a draft (v1): publish it before runs can use it.
pub async fn create(conn: &mut MySqlConnection, actor: &str, body: Create) -> ApiResult<Detail> {
    if !KEY.is_match(&body.key) {
        return Err(ApiError::unprocessable(
            "The key must start with a letter: lowercase letters, digits, - and _, at most 80.",
        ));
    }
    let name = field(&body.name, "name", 1, 160)?;
    let description = field(&body.description, "description", 0, 500)?;
    let note = field(&body.note, "note", 0, 500)?;
    checked(&[&body.system, &body.user_template])?;
    let now = Utc::now();
    let inserted = sqlx::query(
        "INSERT INTO master_prompts (`key`, name, description, active_version_id, revision, created_at, updated_at) \
         VALUES (?, ?, ?, NULL, 1, ?, ?)",
    )
    .bind(&body.key)
    .bind(&name)
    .bind(&description)
    .bind(now)
    .bind(now)
    .execute(&mut *conn)
    .await;
    match inserted {
        Err(error) if is_duplicate(&error) => {
            return Err(ApiError::conflict(format!("Prompt key '{}' is taken.", body.key)));
        }
        other => other?,
    };
    let note = if note.is_empty() { "Initial draft" } else { &note };
    insert_version(
        conn,
        &body.key,
        NewVersion {
            system: &body.system,
            user_template: &body.user_template,
            note,
            status: "draft",
            source: "ui",
            actor: Some(actor),
        },
    )
    .await?;
    get(conn, &body.key).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Meta {
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub revision: u32,
}

pub async fn update_meta(conn: &mut MySqlConnection, key: &str, body: Meta) -> ApiResult<Detail> {
    let name = field(&body.name, "name", 1, 160)?;
    let description = field(&body.description, "description", 0, 500)?;
    let updated = sqlx::query(
        "UPDATE master_prompts SET name = ?, description = ?, revision = revision + 1, updated_at = ? \
         WHERE `key` = ? AND revision = ?",
    )
    .bind(name)
    .bind(description)
    .bind(Utc::now())
    .bind(key)
    .bind(body.revision)
    .execute(&mut *conn)
    .await?;
    if updated.rows_affected() == 0 {
        prompt_row(conn, key).await?;
        return Err(ApiError::conflict("The prompt changed. Reload and try again."));
    }
    get(conn, key).await
}

/// A draft copied from `from`, else the active version, else the newest one.
pub async fn start_draft(conn: &mut MySqlConnection, actor: &str, key: &str, from: Option<&str>) -> ApiResult<Detail> {
    let prompt = prompt_row(conn, key).await?;
    if draft_of(conn, key).await?.is_some() {
        return Err(ApiError::conflict("This prompt already has a draft."));
    }
    let mut base = None;
    if let Some(id) = from.or(prompt.active_version_id.as_deref()) {
        base = version_by_id(conn, key, id).await?;
    }
    if base.is_none() {
        base = sqlx::query_as(concat!(
            "SELECT ",
            version_fields!(),
            " FROM master_prompt_versions v WHERE v.prompt_key = ? ORDER BY v.version DESC LIMIT 1"
        ))
        .bind(key)
        .fetch_optional(&mut *conn)
        .await?;
    }
    let base = base.ok_or_else(|| ApiError::unprocessable("Nothing to copy from."))?;
    let inserted = insert_version(
        conn,
        key,
        NewVersion {
            system: &base.system,
            user_template: &base.user_template,
            note: "",
            status: "draft",
            source: "ui",
            actor: Some(actor),
        },
    )
    .await;
    match inserted {
        // `draft_key` is unique: a concurrent request started the draft first.
        Err(error) if is_duplicate(&error) => return Err(ApiError::conflict("This prompt already has a draft.")),
        other => other?,
    };
    get(conn, key).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DraftSave {
    pub system: String,
    pub user_template: String,
    #[serde(default)]
    pub note: String,
    pub revision: u32,
}

pub async fn save_draft(conn: &mut MySqlConnection, key: &str, body: DraftSave) -> ApiResult<Version> {
    let draft = draft_of(conn, key)
        .await?
        .ok_or_else(|| ApiError::missing("No draft to save. Start a new draft first."))?;
    checked(&[&body.system, &body.user_template])?;
    let note = field(&body.note, "note", 0, 500)?;
    let updated = sqlx::query(
        "UPDATE master_prompt_versions SET `system` = ?, user_template = ?, variables = ?, note = ?, digest = ?, \
         revision = revision + 1 WHERE id = ? AND status = 'draft' AND revision = ?",
    )
    .bind(&body.system)
    .bind(&body.user_template)
    .bind(Json(placeholders(&[&body.system, &body.user_template])))
    .bind(note)
    .bind(digest(&body.system, &body.user_template))
    .bind(&draft.id)
    .bind(body.revision)
    .execute(&mut *conn)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(ApiError::conflict(
            "The draft was changed elsewhere. Reload to continue.",
        ));
    }
    version_by_id(conn, key, &draft.id)
        .await?
        .ok_or_else(ApiError::not_found)
}

pub async fn discard_draft(conn: &mut MySqlConnection, key: &str) -> ApiResult<()> {
    let draft = draft_of(conn, key)
        .await?
        .ok_or_else(|| ApiError::missing("No draft to discard."))?;
    sqlx::query("DELETE FROM master_prompt_versions WHERE id = ?")
        .bind(draft.id)
        .execute(conn)
        .await?;
    Ok(())
}

/// Remove a prompt and its versions. Call history keeps the prompt key. A prompt that still
/// has `backend/prompts/<key>.md` comes back on the next `migrate`.
pub async fn delete(conn: &mut MySqlConnection, key: &str) -> ApiResult<()> {
    prompt_row(conn, key).await?;
    sqlx::query("DELETE FROM master_prompt_versions WHERE prompt_key = ?")
        .bind(key)
        .execute(&mut *conn)
        .await?;
    sqlx::query("DELETE FROM master_prompts WHERE `key` = ?")
        .bind(key)
        .execute(conn)
        .await?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Publish {
    pub revision: u32,
    #[serde(default)]
    pub note: String,
    #[serde(default = "yes")]
    pub activate: bool,
}

fn yes() -> bool {
    true
}

pub async fn publish(conn: &mut MySqlConnection, key: &str, body: Publish) -> ApiResult<Detail> {
    let draft = draft_of(conn, key)
        .await?
        .filter(|draft| draft.revision == body.revision)
        .ok_or_else(|| ApiError::conflict("The draft changed or was already published. Reload first."))?;
    checked(&[&draft.system, &draft.user_template])?;
    if draft.user_template.trim().is_empty() {
        return Err(ApiError::unprocessable("A published version needs a user template."));
    }
    let stamped = digest(&draft.system, &draft.user_template);
    let duplicate: Option<u32> = sqlx::query_scalar(
        "SELECT version FROM master_prompt_versions WHERE prompt_key = ? AND digest = ? AND status <> 'draft' LIMIT 1",
    )
    .bind(key)
    .bind(&stamped)
    .fetch_optional(&mut *conn)
    .await?;
    if let Some(version) = duplicate {
        return Err(ApiError::conflict(format!(
            "Identical to v{version}. Activate that version instead."
        )));
    }
    let note = field(&body.note, "note", 0, 500)?;
    sqlx::query(
        "UPDATE master_prompt_versions SET status = 'published', digest = ?, note = ?, published_at = ?, \
         revision = revision + 1 WHERE id = ?",
    )
    .bind(&stamped)
    .bind(if note.is_empty() { draft.note.clone() } else { note })
    .bind(Utc::now())
    .bind(&draft.id)
    .execute(&mut *conn)
    .await?;
    if body.activate {
        activate_version(conn, key, &draft.id).await?;
    }
    get(conn, key).await
}

/// Point runs at a published version: rolling back is activating an older one.
pub async fn activate(conn: &mut MySqlConnection, key: &str, version_id: &str) -> ApiResult<Detail> {
    prompt_row(conn, key).await?;
    let version = version_by_id(conn, key, version_id)
        .await?
        .ok_or_else(|| ApiError::missing("Version not found."))?;
    if version.status != "published" {
        return Err(ApiError::unprocessable("Only published versions can be activated."));
    }
    activate_version(conn, key, version_id).await?;
    get(conn, key).await
}

// ── prompts as files: backend/prompts/*.md ───────────────────────────────────

static FRONT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)^---[ \t]*\r?\n(.*?)\r?\n---[ \t]*\r?\n(.*)$").expect("a valid pattern"));
static SECTION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)<!--\s*(system|user)\s*-->").expect("a valid pattern"));

#[derive(Debug, PartialEq)]
pub struct PromptFile {
    pub key: String,
    pub name: String,
    pub description: String,
    pub system: String,
    pub user_template: String,
}

/// "release-notes" → "Release Notes".
fn title(stem: &str) -> String {
    stem.split(['-', '_', ' '])
        .filter(|word| !word.is_empty())
        .map(|word| {
            let mut chars = word.chars();
            let first = chars
                .next()
                .map(|c| c.to_uppercase().collect::<String>())
                .unwrap_or_default();
            first + &chars.as_str().to_lowercase()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// `---` front matter (key, name, description), then `<!-- system -->` and `<!-- user -->`.
pub fn parse_file(file: &str, stem: &str, text: &str) -> Result<PromptFile, String> {
    let captures = FRONT
        .captures(text)
        .ok_or_else(|| format!("{file}: missing --- front matter ---"))?;
    let mut meta = HashMap::new();
    for line in captures[1].lines() {
        if let Some((name, value)) = line.split_once(':') {
            let value = value.trim().trim_matches(|c| c == '"' || c == '\'');
            meta.insert(name.trim().to_owned(), value.to_owned());
        }
    }
    let body = &captures[2];
    let mut sections: HashMap<String, String> = HashMap::new();
    let marks: Vec<_> = SECTION.captures_iter(body).collect();
    for (index, mark) in marks.iter().enumerate() {
        let whole = mark.get(0).expect("a match");
        let end = marks
            .get(index + 1)
            .map_or(body.len(), |next| next.get(0).expect("a match").start());
        sections.insert(mark[1].to_lowercase(), body[whole.end()..end].trim().to_owned());
    }
    let system = sections.remove("system").unwrap_or_default();
    let user_template = sections.remove("user").unwrap_or_default();
    if user_template.is_empty() {
        return Err(format!("{file}: needs a <!-- user --> section"));
    }
    for template in [&system, &user_template] {
        check_template(template).map_err(|problem| format!("{file}: {problem}"))?;
    }
    let pick = |name: &str| meta.get(name).filter(|value| !value.is_empty()).cloned();
    let key = pick("key").unwrap_or_else(|| stem.to_owned());
    if !KEY.is_match(&key) {
        return Err(format!(
            "{file}: the key {key:?} must be lowercase letters, digits, - and _"
        ));
    }
    Ok(PromptFile {
        key,
        name: pick("name").unwrap_or_else(|| title(stem)),
        description: meta.get("description").cloned().unwrap_or_default(),
        system,
        user_template,
    })
}

/// A new prompt becomes v1, published and active; a changed file becomes a draft to review in
/// the dashboard. One line per prompt it touched.
pub async fn sync_files(conn: &mut MySqlConnection, directory: &Path) -> anyhow::Result<Vec<String>> {
    let mut report = Vec::new();
    let Ok(entries) = std::fs::read_dir(directory) else {
        return Ok(report);
    };
    let mut files: Vec<_> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "md"))
        .collect();
    files.sort();
    for path in files {
        let file = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let stem = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
        let spec = parse_file(&file, &stem, &std::fs::read_to_string(&path)?).map_err(anyhow::Error::msg)?;
        let note = format!("From {file}");
        let key = &spec.key;
        let exists: Option<String> = sqlx::query_scalar("SELECT `key` FROM master_prompts WHERE `key` = ?")
            .bind(key)
            .fetch_optional(&mut *conn)
            .await?;
        if exists.is_none() {
            let now = Utc::now();
            sqlx::query(
                "INSERT INTO master_prompts (`key`, name, description, active_version_id, revision, created_at, updated_at) \
                 VALUES (?, ?, ?, NULL, 1, ?, ?)",
            )
            .bind(key)
            .bind(&spec.name)
            .bind(&spec.description)
            .bind(now)
            .bind(now)
            .execute(&mut *conn)
            .await?;
            let id = insert_version(conn, key, file_version(&spec, &note, "published")).await?;
            activate_version(conn, key, &id).await?;
            report.push(format!("{key}: created v1"));
            continue;
        }
        let known: Option<u32> = sqlx::query_scalar(
            "SELECT version FROM master_prompt_versions WHERE prompt_key = ? AND digest = ? LIMIT 1",
        )
        .bind(key)
        .bind(digest(&spec.system, &spec.user_template))
        .fetch_optional(&mut *conn)
        .await?;
        if known.is_some() {
            continue;
        }
        if draft_of(conn, key)
            .await
            .map_err(|error| anyhow::anyhow!(error.detail))?
            .is_some()
        {
            report.push(format!("{key}: {file} changed, but a draft exists: left alone"));
            continue;
        }
        insert_version(conn, key, file_version(&spec, &note, "draft")).await?;
        report.push(format!(
            "{key}: {file} changed: a new draft to publish in Configure → Prompts"
        ));
    }
    Ok(report)
}

fn file_version<'a>(spec: &'a PromptFile, note: &'a str, status: &'a str) -> NewVersion<'a> {
    NewVersion {
        system: &spec.system,
        user_template: &spec.user_template,
        note,
        status,
        source: "file",
        actor: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn placeholders_are_found_once_in_order() {
        assert_eq!(placeholders(&["{{b}} and {{ a }}", "{{b}} {{c_1}}"]), ["b", "a", "c_1"]);
        assert!(check_template("Hi {{ name }}").is_ok());
        assert!(check_template("Hi {{Name}}").is_err());
        assert!(check_template("Hi {{name").is_err());
    }

    #[test]
    fn rendering_fills_known_variables() {
        let vars = HashMap::from([("question", "Why?")]);
        assert_eq!(render("Q: {{ question }} {{other}}", &vars), "Q: Why? ");
    }

    #[test]
    fn digests_hash_the_shared_json() {
        // sha256 of {"system":"S","user_template":"U {{x}}"}: the same in every template.
        assert_eq!(
            digest("S", "U {{x}}"),
            format!("{:x}", Sha256::digest(br#"{"system":"S","user_template":"U {{x}}"}"#))
        );
        assert_ne!(digest("a", "b"), digest("a", "c"));
    }

    #[test]
    fn files_parse_into_prompts() {
        let text = "---\nname: \"Agent\"\ndescription: What it does\n---\n\n<!-- system -->\nBe brief.\n\n<!-- user -->\n{{question}}\n";
        let prompt = parse_file("agent.md", "agent", text).unwrap();
        assert_eq!(
            prompt,
            PromptFile {
                key: "agent".into(),
                name: "Agent".into(),
                description: "What it does".into(),
                system: "Be brief.".into(),
                user_template: "{{question}}".into(),
            }
        );
        assert_eq!(title("release-notes"), "Release Notes");
        assert!(parse_file("x.md", "x", "no front matter").is_err());
        assert!(parse_file("x.md", "x", "---\nname: X\n---\n<!-- system -->\nonly system").is_err());
    }
}
