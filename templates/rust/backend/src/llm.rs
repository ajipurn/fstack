//! The model, through genai: one client for OpenAI, Anthropic, Gemini, Bedrock, Ollama and
//! the rest, picked from the model's name, or any OpenAI-compatible endpoint.

use std::time::{Duration, Instant};

use chrono::Utc;
use genai::adapter::AdapterKind;
use genai::chat::{ChatMessage, ChatRequest, ToolCall};
use genai::resolver::{self, AuthData, AuthResolver, Endpoint, ServiceTargetResolver};
use genai::{Client, ModelIden, ServiceTarget};
use serde::{Deserialize, Serialize};
use sqlx::MySqlPool;

use crate::agent::StepError;
use crate::config::{LlmConfig, Rates};
use crate::{db, tools};

const INSTRUCTIONS: &str = "You are the assistant of a small web app. Use the tools when they help \
you answer. A person approves every save_note call before it runs; when they reject one, say so \
instead of trying again. Answer briefly.";

/// A request that runs longer is given up, and not retried: the provider may still bill it.
const TIMEOUT: Duration = Duration::from_secs(120);

pub struct Llm {
    client: Client,
    model: Option<String>,
    provider: String,
    rates: Rates,
    secret: Option<String>,
}

/// One model turn: a final answer, or tool calls to run before the next turn. Recorded in
/// the run's journal, so it is read back instead of asking the model again.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Reply {
    pub text: Option<String>,
    #[serde(default)]
    pub tool_calls: Vec<ToolCall>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Usage {
    pub input_tokens: u32,
    pub output_tokens: u32,
    pub cache_read_tokens: u32,
}

impl Llm {
    pub fn new(config: &LlmConfig) -> anyhow::Result<Self> {
        // An OpenAI-compatible server such as Ollama may need no key, but the adapter wants one.
        let api_key = config
            .api_key
            .clone()
            .or_else(|| config.base_url.as_ref().map(|_| "unused".to_owned()));
        let auth = AuthResolver::from_resolver_fn(move |_: ModelIden| {
            Ok::<_, resolver::Error>(api_key.clone().map(AuthData::from_single))
        });
        let mut client = Client::builder().with_auth_resolver(auth);
        if let Some(base_url) = &config.base_url {
            client = client.with_service_target_resolver(compatible_endpoint(format!("{base_url}/")));
        }

        let provider = match (&config.base_url, &config.model) {
            (Some(url), _) => host(url).to_owned(),
            (None, Some(model)) => AdapterKind::from_model(model)
                .map(|kind| format!("{kind:?}"))
                .unwrap_or_else(|_| "unknown".into()),
            (None, None) => "none".into(),
        };

        Ok(Self {
            client: client.build()?,
            model: config.model.clone(),
            provider,
            rates: config.rates,
            secret: config.api_key.clone(),
        })
    }

    pub fn model(&self) -> Option<&str> {
        self.model.as_deref()
    }

    pub fn provider(&self) -> &str {
        &self.provider
    }

    /// Ask the model, recording the request in fstack_rs_llm_calls whatever happens.
    pub async fn reply(&self, pool: &MySqlPool, run_id: &str, messages: Vec<ChatMessage>) -> Result<Reply, StepError> {
        let model = self.model.as_deref().ok_or_else(|| {
            StepError::Fatal("set APP_LLM_MODEL (and APP_LLM_API_KEY) in backend/.env, then restart the API".into())
        })?;
        let request = ChatRequest::new(messages)
            .with_system(INSTRUCTIONS)
            .with_tools(tools::definitions());

        let started = Instant::now();
        let result = tokio::time::timeout(TIMEOUT, self.client.exec_chat(model, request, None)).await;
        let latency_ms = u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX);

        match result {
            Ok(Ok(response)) => {
                let usage = Usage {
                    input_tokens: count(response.usage.prompt_tokens),
                    output_tokens: count(response.usage.completion_tokens),
                    cache_read_tokens: count(
                        response
                            .usage
                            .prompt_tokens_details
                            .as_ref()
                            .and_then(|details| details.cached_tokens),
                    ),
                };
                self.record(pool, run_id, model, None, usage, latency_ms).await?;
                Ok(Reply {
                    text: response.first_text().map(str::to_owned),
                    tool_calls: response.into_tool_calls(),
                })
            }
            Ok(Err(error)) => {
                let message = self.public_message(&error);
                self.record(pool, run_id, model, Some(&message), Usage::default(), latency_ms)
                    .await?;
                match error.status().map(|status| status.as_u16()) {
                    Some(status) if retryable(status) => Err(StepError::Retry(message)),
                    _ => Err(StepError::Fatal(message)),
                }
            }
            Err(_) => {
                let message = format!("the model didn't answer within {} seconds", TIMEOUT.as_secs());
                self.record(pool, run_id, model, Some(&message), Usage::default(), latency_ms)
                    .await?;
                Err(StepError::Fatal(message))
            }
        }
    }

    async fn record(
        &self,
        pool: &MySqlPool,
        run_id: &str,
        model: &str,
        error: Option<&str>,
        usage: Usage,
        latency_ms: u32,
    ) -> sqlx::Result<()> {
        let cost = error.is_none().then(|| cost(&self.rates, &usage)).flatten();
        sqlx::query(
            "INSERT INTO fstack_rs_llm_calls (id, run_id, provider, model, status, error, input_tokens, \
             output_tokens, cache_read_tokens, cost_usd, latency_ms, created_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(db::new_id())
        .bind(run_id)
        .bind(&self.provider)
        .bind(model)
        .bind(if error.is_some() { "error" } else { "ok" })
        .bind(error.map(|message| truncate(message, 255)))
        .bind(usage.input_tokens)
        .bind(usage.output_tokens)
        .bind(usage.cache_read_tokens)
        .bind(cost)
        .bind(latency_ms)
        .bind(Utc::now())
        .execute(pool)
        .await?;
        Ok(())
    }

    /// The error, safe to store and show: never the key.
    fn public_message(&self, error: &genai::Error) -> String {
        let message = match error {
            genai::Error::RequiresApiKey { .. } | genai::Error::NoAuthData { .. } => {
                "set APP_LLM_API_KEY in backend/.env to the provider's key".to_owned()
            }
            _ => match error.status() {
                Some(status) => format!("{} answered HTTP {}", self.provider, status.as_u16()),
                None => error.to_string(),
            },
        };
        let message = match &self.secret {
            Some(secret) if !secret.is_empty() => message.replace(secret.as_str(), "***"),
            _ => message,
        };
        truncate(&message, 400)
    }
}

/// Rate limits and overloaded or failing servers: the provider didn't process the request.
pub fn retryable(status: u16) -> bool {
    matches!(status, 429 | 500 | 502 | 503 | 504)
}

/// USD for one call, or None when the input or output rate is unknown.
pub fn cost(rates: &Rates, usage: &Usage) -> Option<f64> {
    let (input, output) = (rates.input?, rates.output?);
    let cached = f64::from(usage.cache_read_tokens.min(usage.input_tokens));
    let uncached = f64::from(usage.input_tokens) - cached;
    let cache_read = rates.cache_read.unwrap_or(input);
    Some((uncached * input + cached * cache_read + f64::from(usage.output_tokens) * output) / 1_000_000.0)
}

/// Sends every model to an OpenAI-compatible endpoint, such as Ollama, OpenRouter or Workers AI.
fn compatible_endpoint(base_url: String) -> ServiceTargetResolver {
    ServiceTargetResolver::from_resolver_fn(move |target: ServiceTarget| {
        Ok::<_, resolver::Error>(ServiceTarget {
            endpoint: Endpoint::from_owned(base_url.clone()),
            model: ModelIden::new(AdapterKind::OpenAI, target.model.model_name),
            auth: target.auth,
        })
    })
}

fn host(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    rest.split('/').next().unwrap_or(rest)
}

fn count(tokens: Option<i32>) -> u32 {
    u32::try_from(tokens.unwrap_or_default()).unwrap_or_default()
}

pub fn truncate(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATES: Rates = Rates {
        input: Some(2.0),
        output: Some(8.0),
        cache_read: Some(0.5),
    };

    #[test]
    fn cached_input_is_priced_at_the_cache_rate() {
        let usage = Usage {
            input_tokens: 1_000_000,
            output_tokens: 500_000,
            cache_read_tokens: 400_000,
        };
        let cost = cost(&RATES, &usage).unwrap();
        assert!((cost - (0.6 * 2.0 + 0.4 * 0.5 + 0.5 * 8.0)).abs() < 1e-9);
    }

    #[test]
    fn calls_without_both_rates_are_unpriced() {
        let usage = Usage {
            input_tokens: 10,
            output_tokens: 10,
            cache_read_tokens: 0,
        };
        assert_eq!(
            cost(
                &Rates {
                    input: Some(1.0),
                    ..Rates::default()
                },
                &usage
            ),
            None
        );
    }

    #[test]
    fn only_unprocessed_requests_are_retried() {
        assert!(retryable(429) && retryable(503));
        assert!(!retryable(400) && !retryable(401) && !retryable(404));
    }

    #[test]
    fn hosts_name_compatible_endpoints() {
        assert_eq!(host("https://openrouter.ai/api/v1"), "openrouter.ai");
        assert_eq!(host("http://127.0.0.1:11434/v1"), "127.0.0.1:11434");
    }

    #[test]
    fn truncation_keeps_whole_characters() {
        assert_eq!(truncate("héllo", 2), "hé…");
        assert_eq!(truncate("hi", 5), "hi");
    }
}
