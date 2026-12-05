//! What the agent runs with: a provider from Configure → Providers, one of its models, and
//! the active version of the `agent` prompt (Configure → Prompts). The workspace's choice of
//! provider and model is the `agent_model` row of `sys_settings`, set on the Agent page; a run
//! may name others. A run fixes all three when it is queued.

use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::MySqlConnection;

use crate::crypto::Cipher;
use crate::error::{ApiError, ApiResult};
use crate::llm::Setup;
use crate::prompts::{self, Version};
use crate::providers::{self, Row};

const SETTING: &str = "agent_model";

/// The workspace's provider and model for the agent.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Choice {
    pub provider_id: String,
    pub model: String,
}

pub async fn choice(conn: &mut MySqlConnection) -> sqlx::Result<Option<Choice>> {
    let value: Option<String> = sqlx::query_scalar("SELECT CAST(value AS CHAR) FROM sys_settings WHERE name = ?")
        .bind(SETTING)
        .fetch_optional(conn)
        .await?;
    Ok(value.and_then(|value| serde_json::from_str(&value).ok()))
}

pub async fn save_choice(conn: &mut MySqlConnection, choice: &Choice) -> sqlx::Result<()> {
    let value = serde_json::to_string(choice).expect("a choice serializes");
    let now = Utc::now();
    sqlx::query(
        "INSERT INTO sys_settings (name, value, updated_at) VALUES (?, ?, ?) \
         ON DUPLICATE KEY UPDATE value = ?, updated_at = ?",
    )
    .bind(SETTING)
    .bind(&value)
    .bind(now)
    .bind(&value)
    .bind(now)
    .execute(conn)
    .await?;
    Ok(())
}

/// A provider, model and prompt version runs can use, or what's missing (safe to show).
pub struct Resolved {
    pub provider: Row,
    pub model: String,
    pub prompt: Version,
}

const PROMPT_MISSING: &str = "Publish the agent prompt in Configure → Prompts (`bun run db:migrate` \
     creates it from backend/prompts/agent.md).";

/// The provider and model a run names, else the workspace's choice, with the active agent
/// prompt. `Ok(Err(problem))` says what to set up first.
pub async fn resolve(
    conn: &mut MySqlConnection,
    provider: Option<&str>,
    model: Option<&str>,
) -> ApiResult<Result<Resolved, String>> {
    let provider = provider.map(str::trim).filter(|provider| !provider.is_empty());
    let model = model.map(str::trim).filter(|model| !model.is_empty());
    let saved = choice(conn).await?;
    let row = match provider.or(saved.as_ref().map(|choice| choice.provider_id.as_str())) {
        Some(reference) => providers::find(conn, reference).await?,
        None => None,
    };
    let Some(row) = row else {
        let any: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM master_providers")
            .fetch_one(&mut *conn)
            .await?;
        return Ok(Err(match (provider, any) {
            (Some(reference), _) => format!("There is no provider {reference:?}."),
            (None, 0) => "Add a provider in Configure → Providers.".into(),
            (None, _) => "Pick the agent's provider and model on the Agent page.".into(),
        }));
    };
    if !row.enabled {
        return Ok(Err(format!(
            "{} is disabled: enable it in Configure → Providers, or pick another provider.",
            row.name
        )));
    }
    // A run naming another provider doesn't take the saved model with it.
    let same_provider = saved.as_ref().is_some_and(|choice| choice.provider_id == row.id);
    let model = model.or(saved
        .as_ref()
        .filter(|_| same_provider)
        .map(|choice| choice.model.as_str()));
    let Some(model) = model else {
        return Ok(Err(format!("Pick one of {}'s models for the agent.", row.name)));
    };
    if model.chars().count() > 200 {
        return Ok(Err("A model id is at most 200 characters.".into()));
    }
    let Some(prompt) = prompts::active_version(conn, prompts::AGENT).await? else {
        return Ok(Err(PROMPT_MISSING.into()));
    };
    Ok(Ok(Resolved {
        model: model.to_owned(),
        provider: row,
        prompt,
    }))
}

/// What a claimed run calls the model with: the provider, model and prompt version it was
/// queued with, or the agent's current ones for a run from before they were recorded.
/// `Ok(Err(problem))` fails the run.
pub async fn for_run(
    conn: &mut MySqlConnection,
    cipher: &Cipher,
    provider_id: Option<&str>,
    model: Option<&str>,
    prompt_version_id: Option<&str>,
) -> ApiResult<Result<Setup, String>> {
    let (row, model, prompt) = match (provider_id, model) {
        (Some(id), Some(model)) => {
            let Some(row) = providers::find(conn, id).await? else {
                return Ok(Err("the run's provider was removed".into()));
            };
            let prompt = match prompt_version_id {
                Some(id) => prompts::version(conn, id).await?,
                None => prompts::active_version(conn, prompts::AGENT).await?,
            };
            let Some(prompt) = prompt else {
                return Ok(Err("the run's prompt version was deleted".into()));
            };
            (row, model.to_owned(), prompt)
        }
        _ => match resolve(conn, None, None).await? {
            Ok(resolved) => (resolved.provider, resolved.model, resolved.prompt),
            Err(problem) => return Ok(Err(problem)),
        },
    };
    if !row.enabled {
        return Ok(Err(format!("{} is disabled", row.name)));
    }
    let connection = row.connection(cipher)?;
    Ok(Ok(Setup {
        connection,
        model,
        prompt,
    }))
}

/// GET /api/agent: what new runs would use, or what to set up first.
#[derive(Debug, Serialize)]
pub struct Info {
    pub provider_id: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub prompt: Option<PromptInfo>,
    /// Why a run can't start yet, safe to show; None when it can.
    pub problem: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct PromptInfo {
    pub key: String,
    pub version: u32,
    pub digest: String,
}

pub async fn info(conn: &mut MySqlConnection) -> ApiResult<Info> {
    let saved = choice(conn).await?;
    let provider = match &saved {
        Some(choice) => providers::find(conn, &choice.provider_id).await?,
        None => None,
    };
    let prompt = prompts::active_version(conn, prompts::AGENT).await?;
    let problem = resolve(conn, None, None).await?.err();
    Ok(Info {
        provider_id: provider.as_ref().map(|row| row.id.clone()),
        provider: provider.as_ref().map(|row| row.name.clone()),
        model: saved.filter(|_| provider.is_some()).map(|choice| choice.model),
        prompt: prompt.map(|version| PromptInfo {
            key: version.prompt_key,
            version: version.version,
            digest: version.digest,
        }),
        problem,
    })
}

/// PUT /api/agent: the workspace's provider and model for new runs.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChoiceInput {
    pub provider_id: String,
    pub model: String,
}

pub async fn choose(conn: &mut MySqlConnection, input: ChoiceInput) -> ApiResult<Info> {
    let row = providers::row(conn, input.provider_id.trim()).await?;
    let model = input.model.trim();
    if model.is_empty() || model.chars().count() > 200 {
        return Err(ApiError::unprocessable(
            "Pick a model (an id of at most 200 characters).",
        ));
    }
    save_choice(
        conn,
        &Choice {
            provider_id: row.id,
            model: model.to_owned(),
        },
    )
    .await?;
    info(conn).await
}
