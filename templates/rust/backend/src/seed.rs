//! What `migrate` does after the migrations, every time and safely: turn
//! `backend/prompts/*.md` into prompts, turn the APP_LLM_* settings of a project from before
//! Configure → Providers into a provider (when there is none), and load the prices of the
//! catalogs in use. Never at API startup.

use std::path::{Path, PathBuf};

use genai::adapter::AdapterKind;
use sqlx::MySqlPool;

use crate::config::Config;
use crate::crypto::Cipher;
use crate::{pricing, prompts, providers, setup};

/// `backend/prompts` from the project root, `prompts` from `backend/`.
pub fn prompts_dir() -> PathBuf {
    if Path::new("backend/Cargo.toml").is_file() {
        PathBuf::from("backend/prompts")
    } else {
        PathBuf::from("prompts")
    }
}

/// One line per thing it did.
pub async fn run(
    pool: &MySqlPool,
    config: &Config,
    cipher: &Cipher,
    http: &reqwest::Client,
    prompts_dir: &Path,
) -> anyhow::Result<Vec<String>> {
    let mut report = Vec::new();

    let mut tx = pool.begin().await?;
    let lines = prompts::sync_files(&mut tx, prompts_dir).await?;
    tx.commit().await?;
    if lines.is_empty() {
        report.push("prompts: up to date".into());
    }
    report.extend(lines.into_iter().map(|line| format!("prompt {line}")));

    let mut tx = pool.begin().await?;
    let line = bootstrap_provider(&mut tx, config, cipher).await?;
    tx.commit().await?;
    report.extend(line);

    if let Some(synced) = pricing::load_missing(pool, http, &config.models_dev_url)
        .await
        .filter(|synced| synced.models > 0)
    {
        report.push(format!(
            "prices: {} models in {} catalogs from models.dev",
            synced.models, synced.catalogs
        ));
    }
    Ok(report)
}

/// The provider APP_LLM_MODEL, APP_LLM_API_KEY and APP_LLM_BASE_URL describe, made the agent's
/// with that model when the project has no provider yet. APP_LLM_*_RATE become a manual price.
async fn bootstrap_provider(
    conn: &mut sqlx::MySqlConnection,
    config: &Config,
    cipher: &Cipher,
) -> anyhow::Result<Option<String>> {
    let llm = &config.llm;
    let Some(model) = &llm.model else {
        return Ok(None);
    };
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM master_providers")
        .fetch_one(&mut *conn)
        .await?;
    if count > 0 {
        return Ok(Some(
            "provider: providers exist, so APP_LLM_* in backend/.env is unused: remove it".into(),
        ));
    }
    // genai's `namespace::model` names the adapter; the provider's kind does that here.
    let model = model.rsplit_once("::").map_or(model.as_str(), |(_, name)| name);
    let (name, kind, base_url, protocol) = match (&llm.base_url, AdapterKind::from_model(model)) {
        (Some(url), _) => (host(url).to_owned(), "openai", url.clone(), "chat"),
        // OpenAI's own API: Responses, which takes function tools from every model (gpt-6-luna
        // refuses them on Chat Completions while it reasons).
        (None, Ok(AdapterKind::OpenAI | AdapterKind::OpenAIResp)) => {
            ("OpenAI".into(), "openai", String::new(), "responses")
        }
        (None, Ok(AdapterKind::Anthropic)) => ("Anthropic".into(), "anthropic", String::new(), "chat"),
        (None, Ok(AdapterKind::Gemini | AdapterKind::GeminiIx)) => {
            ("Google Gemini".into(), "google", String::new(), "chat")
        }
        (None, Ok(AdapterKind::Ollama)) => ("Ollama".into(), "openai", "http://localhost:11434/v1".into(), "chat"),
        (None, _) => {
            return Ok(Some(format!(
                "provider: couldn't tell which provider serves {model:?} (APP_LLM_MODEL): \
                 add it in Configure → Providers, or set APP_LLM_BASE_URL"
            )));
        }
    };
    let input = providers::Input {
        name,
        kind: kind.into(),
        protocol: Some(protocol.into()),
        base_url,
        region: String::new(),
        catalog_id: String::new(),
        models: vec![model.to_owned()],
        enabled: true,
        api_key: llm.api_key.clone().unwrap_or_default(),
        revision: None,
        provider_id: None,
        model: None,
    };
    let checked = input
        .check()
        .map_err(|error| anyhow::anyhow!("APP_LLM_* doesn't make a valid provider: {}", error.detail))?;
    let created = providers::create(conn, cipher, checked)
        .await
        .map_err(|error| anyhow::anyhow!(error.detail))?;
    if setup::choice(conn).await?.is_none() {
        setup::save_choice(
            conn,
            &setup::Choice {
                provider_id: created.id.clone(),
                model: model.to_owned(),
            },
        )
        .await?;
    }
    let mut line = format!(
        "provider: created {:?} from APP_LLM_* with {model}, the agent's model: remove APP_LLM_* from backend/.env",
        created.name
    );
    if let (Some(input), Some(output)) = (llm.rates.input, llm.rates.output) {
        let manual = pricing::Manual {
            catalog_id: created.catalog_id.clone(),
            model_id: model.to_owned(),
            name: String::new(),
            input,
            output,
            cache_read: llm.rates.cache_read,
            cache_write: None,
        };
        pricing::set_manual(conn, &manual)
            .await
            .map_err(|error| anyhow::anyhow!(error.detail))?;
        line.push_str(&format!(
            " (its APP_LLM_*_RATE prices are a manual price in {})",
            created.catalog_id
        ));
    }
    Ok(Some(line))
}

fn host(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    rest.split('/').next().unwrap_or(rest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosts_name_compatible_endpoints() {
        assert_eq!(host("https://openrouter.ai/api/v1"), "openrouter.ai");
        assert_eq!(host("http://127.0.0.1:11434/v1"), "127.0.0.1:11434");
    }
}
