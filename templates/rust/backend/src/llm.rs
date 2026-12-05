//! The model, through genai, on a provider from Configure → Providers: OpenAI (Chat
//! Completions or Responses) and any OpenAI-compatible URL (Workers AI, Microsoft Foundry,
//! Bedrock Mantle, Ollama…), Anthropic (and Claude in Foundry), Google Gemini, and Amazon
//! Bedrock's Converse API with a Bedrock API key. Model lists (a connection test that spends
//! no tokens) are plain HTTP requests here too: the only module that talks to providers.
//!
//! Keys are always passed explicitly: genai never falls back to a key or URL from the host's
//! environment. Retries belong to the agent's journal, so none happen here.

use std::collections::{BTreeSet, HashSet};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use chrono::Utc;
use genai::adapter::AdapterKind;
use genai::chat::{ChatMessage, ChatRequest, ToolCall};
use genai::resolver::{self, AuthData, AuthResolver, Endpoint, ServiceTargetResolver};
use genai::{Client, ModelIden, ServiceTarget};
use regex::Regex;
use reqwest::header::HeaderMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::MySqlPool;
use sqlx::types::Json;

use crate::agent::StepError;
use crate::pricing::{self, Usage};
use crate::prompts::Version;
use crate::{db, providers, tools};

/// A request that runs longer is given up, and not retried: the provider may still bill it.
const TIMEOUT: Duration = Duration::from_secs(120);
/// Listing models is quick, or the endpoint is wrong.
const LIST_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_MODELS: usize = 2000;
const WORKERS_AI_PAGE: usize = 50;
const ANTHROPIC_VERSION: &str = "2023-06-01";

/// OpenAI-style lists include every model; these are clearly not text generation.
static NOT_TEXT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)embed|tts|whisper|dall-e|davinci|babbage|moderation|transcri|realtime|audio|image|sora")
        .expect("a valid pattern")
});

/// Provider and model pairs whose Chat Completions endpoint sent the agent to the Responses
/// API (gpt-6-luna takes function tools only there while it reasons): their next requests go
/// straight to Responses, until the API restarts.
static ON_RESPONSES: LazyLock<Mutex<HashSet<(String, String)>>> = LazyLock::new(Mutex::default);

/// What calling a provider needs: its endpoint and key, decrypted for this call only.
#[derive(Clone)]
pub struct Connection {
    pub provider_id: Option<String>,
    pub name: String,
    pub kind: String,
    pub protocol: String,
    pub base_url: String,
    pub region: String,
    /// The models.dev catalog its prices come from (resolved: never blank for known kinds).
    pub catalog_id: String,
    pub api_key: Option<String>,
}

impl std::fmt::Debug for Connection {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Connection")
            .field("name", &self.name)
            .field("kind", &self.kind)
            .field("base_url", &self.base_url)
            .field("api_key", &self.api_key.as_ref().map(|_| "***"))
            .finish()
    }
}

impl Connection {
    /// Which provider and model `ON_RESPONSES` remembers: the row, or the endpoint for a
    /// connection under test.
    fn remembered(&self, model: &str) -> (String, String) {
        (
            self.provider_id.clone().unwrap_or_else(|| self.endpoint()),
            model.to_owned(),
        )
    }

    /// This connection on OpenAI's Responses API.
    fn on_responses(&self) -> Self {
        Self {
            protocol: "responses".into(),
            ..self.clone()
        }
    }

    /// Whether this refusal asks for the Responses API instead of Chat Completions: OpenAI's
    /// says to use /v1/responses (gpt-6-luna with function tools while it reasons), and so do
    /// endpoints that copy it. Nothing was processed, so the same request can go there.
    fn sent_to_responses(&self, error: &genai::Error) -> bool {
        self.kind == "openai"
            && self.protocol != "responses"
            && error.status().map(|status| status.as_u16()) == Some(400)
            && error_body(error).is_some_and(|body| {
                let body = body.to_ascii_lowercase();
                body.contains("/v1/responses") || body.contains("responses api")
            })
    }

    /// genai's adapter for a model on this provider.
    fn adapter(&self, model: &str) -> AdapterKind {
        match self.kind.as_str() {
            "anthropic" => AdapterKind::Anthropic,
            "bedrock" => AdapterKind::BedrockApi,
            "google" => match AdapterKind::from_model(model) {
                Ok(kind @ (AdapterKind::Gemini | AdapterKind::GeminiIx)) => kind,
                _ => AdapterKind::Gemini,
            },
            _ if self.protocol == "responses" => AdapterKind::OpenAIResp,
            _ => AdapterKind::OpenAI,
        }
    }

    /// The API root genai appends its paths to (`chat/completions`, `messages`, …).
    fn endpoint(&self) -> String {
        let base = self.base_url.trim_end_matches('/');
        match self.kind.as_str() {
            "anthropic" if base.is_empty() => "https://api.anthropic.com/v1/".into(),
            "anthropic" => format!("{base}/v1/"),
            "google" => "https://generativelanguage.googleapis.com/v1beta/".into(),
            "bedrock" => format!("https://bedrock-runtime.{}.amazonaws.com/", self.region),
            _ if base.is_empty() => "https://api.openai.com/v1/".into(),
            _ => format!("{base}/"),
        }
    }

    fn key(&self) -> Result<&str, String> {
        match (&self.api_key, self.kind.as_str()) {
            (Some(key), _) if !key.is_empty() => Ok(key),
            // Local servers (Ollama, vLLM) take any key.
            (_, "openai") => Ok("not-needed"),
            (_, "bedrock") => Err("Enter a Bedrock API key for this provider.".into()),
            _ => Err("Enter an API key for this provider.".into()),
        }
    }

    /// An error message safe to store and show: never the key.
    fn scrub(&self, message: &str) -> String {
        let message = match &self.api_key {
            Some(key) if key.len() >= 4 => message.replace(key.as_str(), "***"),
            _ => message.to_owned(),
        };
        truncate(&message, 400)
    }
}

/// One model turn: a final answer, or tool calls to run before the next turn. Recorded in
/// the run's journal, so it is read back instead of asking the model again.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Reply {
    pub text: Option<String>,
    #[serde(default)]
    pub tool_calls: Vec<ToolCall>,
}

/// What a run calls the model with: the provider, the model and the prompt version, fixed
/// when the run was queued.
pub struct Setup {
    pub connection: Connection,
    pub model: String,
    pub prompt: Version,
}

/// A provider's model list. For Microsoft Foundry it is the deployments typed in, kept once
/// the key works.
#[derive(Debug, Serialize)]
pub struct ModelList {
    pub models: Vec<String>,
    pub latency_ms: u32,
    pub deployments: bool,
}

/// A provider's answer, genai's error, or the timeout.
type Sent = Result<genai::Result<genai::chat::ChatResponse>, tokio::time::error::Elapsed>;

pub struct Llm {
    http: reqwest::Client,
}

impl Llm {
    pub fn new() -> anyhow::Result<Self> {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .build()?;
        Ok(Self { http })
    }

    pub fn http(&self) -> &reqwest::Client {
        &self.http
    }

    fn client(&self, connection: &Connection, model: &str) -> Result<Client, String> {
        let key = connection.key()?.to_owned();
        let adapter = connection.adapter(model);
        let endpoint = connection.endpoint();
        let auth_key = key.clone();
        let auth = AuthResolver::from_resolver_fn(move |_: ModelIden| {
            Ok::<_, resolver::Error>(Some(AuthData::from_single(auth_key.clone())))
        });
        let target = ServiceTargetResolver::from_resolver_fn(move |target: ServiceTarget| {
            Ok::<_, resolver::Error>(ServiceTarget {
                endpoint: Endpoint::from_owned(endpoint.clone()),
                model: ModelIden::new(adapter, target.model.model_name),
                auth: AuthData::from_single(key.clone()),
            })
        });
        Client::builder()
            .with_reqwest(self.http.clone())
            .with_auth_resolver(auth)
            .with_service_target_resolver(target)
            .build()
            .map_err(|error| error.to_string())
    }

    /// Ask the model, recording the request in trans_llm_calls whatever happens.
    pub async fn reply(
        &self,
        pool: &MySqlPool,
        run_id: &str,
        setup: &Setup,
        messages: Vec<ChatMessage>,
    ) -> Result<Reply, StepError> {
        let Setup {
            connection,
            model,
            prompt,
        } = setup;
        let mut request = ChatRequest::new(messages).with_tools(tools::definitions());
        if !prompt.system.trim().is_empty() {
            request = request.with_system(prompt.system.as_str());
        }
        let remembered = connection.remembered(model);
        let switched = ON_RESPONSES.lock().is_ok_and(|known| known.contains(&remembered));
        let mut connection = if switched && connection.kind == "openai" {
            connection.on_responses()
        } else {
            connection.clone()
        };

        let mut sent = self.send(&connection, model, request.clone()).await;
        if let Ok((Ok(Err(error)), latency_ms)) = &sent
            && connection.sent_to_responses(error)
        {
            let message = format!(
                "Chat Completions refused, asked again on the Responses API: {}",
                public_message(&connection, error)
            );
            record(pool, run_id, setup, Err(&message), Usage::default(), *latency_ms).await?;
            tracing::info!(provider = %connection.name, %model, "Chat Completions sent the agent to the Responses API: using it from now on");
            if let Ok(mut known) = ON_RESPONSES.lock() {
                known.insert(remembered);
            }
            connection = connection.on_responses();
            sent = self.send(&connection, model, request).await;
        }

        let (result, latency_ms) = match sent {
            Ok(sent) => sent,
            Err(message) => {
                record(pool, run_id, setup, Err(&message), Usage::default(), 0).await?;
                return Err(StepError::Fatal(message));
            }
        };
        match result {
            Ok(Ok(response)) => {
                let details = response.usage.prompt_tokens_details.as_ref();
                let usage = Usage {
                    input_tokens: count(response.usage.prompt_tokens),
                    output_tokens: count(response.usage.completion_tokens),
                    cache_read_tokens: count(details.and_then(|details| details.cached_tokens)),
                    cache_write_tokens: count(details.and_then(|details| details.cache_creation_tokens)),
                };
                record(pool, run_id, setup, Ok(()), usage, latency_ms).await?;
                Ok(Reply {
                    text: response.first_text().map(str::to_owned),
                    tool_calls: response.into_tool_calls(),
                })
            }
            Ok(Err(error)) => {
                let message = public_message(&connection, &error);
                record(pool, run_id, setup, Err(&message), Usage::default(), latency_ms).await?;
                match error.status().map(|status| status.as_u16()) {
                    Some(status) if retryable(status) => Err(StepError::Retry(message)),
                    _ => Err(StepError::Fatal(message)),
                }
            }
            Err(_) => {
                let message = format!("the model didn't answer within {} seconds", TIMEOUT.as_secs());
                record(pool, run_id, setup, Err(&message), Usage::default(), latency_ms).await?;
                Err(StepError::Fatal(message))
            }
        }
    }

    /// One request to the provider, timed: the answer (or genai's error, or the timeout) and
    /// how long it took, or why no request could be made.
    async fn send(&self, connection: &Connection, model: &str, request: ChatRequest) -> Result<(Sent, u32), String> {
        let client = self.client(connection, model)?;
        let started = Instant::now();
        let result = tokio::time::timeout(TIMEOUT, client.exec_chat(model, request, None)).await;
        let latency_ms = u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX);
        Ok((result, latency_ms))
    }

    /// The text models the provider serves, sorted: doubles as a connection test that costs
    /// no tokens. The error is safe to show.
    pub async fn list_models(&self, connection: &Connection, deployments: &[String]) -> Result<ModelList, String> {
        let started = Instant::now();
        let foundry = providers::foundry_root(&connection.kind, &connection.base_url);
        let listed = tokio::time::timeout(LIST_TIMEOUT, async {
            if let Some(root) = &foundry {
                self.check_foundry_key(connection, root).await?;
                return Ok(deployments.to_vec());
            }
            if let Some(root) = providers::workers_ai_root(&connection.kind, &connection.base_url) {
                return self.workers_ai_models(connection, &root).await;
            }
            match connection.kind.as_str() {
                "anthropic" => self.anthropic_models(connection).await,
                "google" => self.gemini_models(connection).await,
                "bedrock" => self.bedrock_models(connection).await,
                _ => self.openai_models(connection).await,
            }
        })
        .await
        .unwrap_or_else(|_| Err(format!("no answer within {} seconds", LIST_TIMEOUT.as_secs())));
        let latency_ms = u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX);
        let models = listed.map_err(|message| connection.scrub(&message))?;
        let models: BTreeSet<String> = models
            .into_iter()
            .map(|model| model.trim().to_owned())
            .filter(|model| !model.is_empty() && model.chars().count() <= 200)
            .collect();
        Ok(ModelList {
            models: models.into_iter().take(MAX_MODELS).collect(),
            latency_ms,
            deployments: foundry.is_some(),
        })
    }

    async fn get_json(&self, service: &str, url: &str, headers: HeaderMap) -> Result<Value, String> {
        let response = self
            .http
            .get(url)
            .headers(headers)
            .send()
            .await
            .map_err(|error| format!("couldn't reach {service}: {}", error.without_url()))?;
        let status = response.status();
        let body: Value = response.json().await.unwrap_or(Value::Null);
        if status.is_success() {
            return Ok(body);
        }
        let detail = body
            .pointer("/error/message")
            .or_else(|| body.pointer("/errors/0/message"))
            .or_else(|| body.get("message"))
            .and_then(Value::as_str)
            .map(|detail| format!(": {detail}"))
            .unwrap_or_default();
        Err(format!("{service} answered {}{detail}", status.as_u16()))
    }

    fn headers(pairs: &[(&'static str, &str)]) -> Result<HeaderMap, String> {
        let mut headers = HeaderMap::new();
        for (name, value) in pairs {
            let value = value
                .parse()
                .map_err(|_| "The API key has characters a header can't carry.".to_owned())?;
            headers.insert(*name, value);
        }
        Ok(headers)
    }

    async fn openai_models(&self, connection: &Connection) -> Result<Vec<String>, String> {
        let root = connection.endpoint();
        let headers = Self::headers(&[("authorization", &format!("Bearer {}", connection.key()?))])?;
        let body = self
            .get_json(&connection.name, &format!("{root}models"), headers)
            .await?;
        Ok(ids(body.get("data"), "id")
            .into_iter()
            .filter(|id| !NOT_TEXT.is_match(id))
            .collect())
    }

    async fn anthropic_models(&self, connection: &Connection) -> Result<Vec<String>, String> {
        let root = connection.endpoint();
        let key = connection.key()?;
        let mut models = Vec::new();
        let mut after: Option<String> = None;
        for _ in 0..20 {
            let headers = Self::headers(&[("x-api-key", key), ("anthropic-version", ANTHROPIC_VERSION)])?;
            let mut url = format!("{root}models?limit=1000");
            if let Some(after) = &after {
                url.push_str(&format!("&after_id={after}"));
            }
            let body = self.get_json(&connection.name, &url, headers).await?;
            models.extend(ids(body.get("data"), "id"));
            match body.get("last_id").and_then(Value::as_str) {
                Some(last) if body.get("has_more") == Some(&Value::Bool(true)) => after = Some(last.to_owned()),
                _ => break,
            }
        }
        Ok(models)
    }

    async fn gemini_models(&self, connection: &Connection) -> Result<Vec<String>, String> {
        let key = connection.key()?;
        let mut models = Vec::new();
        let mut token: Option<String> = None;
        for _ in 0..20 {
            let headers = Self::headers(&[("x-goog-api-key", key)])?;
            let mut url = format!("{}models?pageSize=1000", connection.endpoint());
            if let Some(token) = &token {
                url.push_str(&format!("&pageToken={token}"));
            }
            let body = self.get_json(&connection.name, &url, headers).await?;
            for model in body.get("models").and_then(Value::as_array).into_iter().flatten() {
                let generates = model
                    .get("supportedGenerationMethods")
                    .and_then(Value::as_array)
                    .is_some_and(|methods| methods.iter().any(|method| method == "generateContent"));
                if let (true, Some(name)) = (generates, model.get("name").and_then(Value::as_str)) {
                    models.push(name.trim_start_matches("models/").to_owned());
                }
            }
            match body.get("nextPageToken").and_then(Value::as_str) {
                Some(next) if !next.is_empty() => token = Some(next.to_owned()),
                _ => break,
            }
        }
        Ok(models)
    }

    /// On-demand text models plus the inference profiles newer models need (`us.anthropic.…`),
    /// from Bedrock's control plane, with the Bedrock API key as a bearer token.
    async fn bedrock_models(&self, connection: &Connection) -> Result<Vec<String>, String> {
        let root = format!("https://bedrock.{}.amazonaws.com", connection.region);
        let bearer = format!("Bearer {}", connection.key()?);
        let mut models = Vec::new();
        let profiles = self
            .get_json(
                "Bedrock",
                &format!("{root}/inference-profiles?maxResults=1000&typeEquals=SYSTEM_DEFINED"),
                Self::headers(&[("authorization", &bearer)])?,
            )
            .await;
        // Without bedrock:ListInferenceProfiles the on-demand models still list.
        if let Ok(body) = profiles {
            for profile in body
                .get("inferenceProfileSummaries")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                if profile.get("status").and_then(Value::as_str) == Some("ACTIVE")
                    && let Some(id) = profile.get("inferenceProfileId").and_then(Value::as_str)
                {
                    models.push(id.to_owned());
                }
            }
        }
        let body = self
            .get_json(
                "Bedrock",
                &format!("{root}/foundation-models?byOutputModality=TEXT"),
                Self::headers(&[("authorization", &bearer)])?,
            )
            .await?;
        for summary in body
            .get("modelSummaries")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let active = summary
                .pointer("/modelLifecycle/status")
                .and_then(Value::as_str)
                .is_none_or(|status| status == "ACTIVE");
            let on_demand = summary
                .get("inferenceTypesSupported")
                .and_then(Value::as_array)
                .is_some_and(|types| types.iter().any(|kind| kind == "ON_DEMAND"));
            if let (true, true, Some(id)) = (active, on_demand, summary.get("modelId").and_then(Value::as_str)) {
                models.push(id.to_owned());
            }
        }
        Ok(models)
    }

    /// Text Generation models in the account's Workers AI catalog: its OpenAI-compatible API
    /// has no /models.
    async fn workers_ai_models(&self, connection: &Connection, root: &str) -> Result<Vec<String>, String> {
        let bearer = format!("Bearer {}", connection.key()?);
        let mut models = Vec::new();
        for page in 1..=MAX_MODELS / WORKERS_AI_PAGE {
            let body = self
                .get_json(
                    "Workers AI",
                    &format!("{root}/models/search?page={page}&per_page={WORKERS_AI_PAGE}"),
                    Self::headers(&[("authorization", &bearer)])?,
                )
                .await?;
            let listed = body
                .get("result")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            for model in &listed {
                let task = model
                    .pointer("/task/name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_lowercase()
                    .replace('-', " ");
                if let ("text generation", Some(name)) = (task.as_str(), model.get("name").and_then(Value::as_str)) {
                    models.push(name.to_owned());
                }
            }
            if listed.len() < WORKERS_AI_PAGE {
                break;
            }
        }
        Ok(models)
    }

    /// One free request to the resource's OpenAI v1 model list: Claude's endpoint has none,
    /// and the same key opens both. That list is what the resource could deploy, not its
    /// deployments, so only the answer's status matters.
    async fn check_foundry_key(&self, connection: &Connection, root: &str) -> Result<(), String> {
        let headers = Self::headers(&[("api-key", connection.key()?)])?;
        self.get_json("Foundry", &format!("{root}/openai/v1/models"), headers)
            .await
            .map(|_| ())
    }
}

/// The `field` of every object in a JSON array.
fn ids(list: Option<&Value>, field: &str) -> Vec<String> {
    list.and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|item| item.get(field).and_then(Value::as_str).map(str::to_owned))
        .collect()
}

/// One row per provider request, priced with the rates its catalog has now.
async fn record(
    pool: &MySqlPool,
    run_id: &str,
    setup: &Setup,
    outcome: Result<(), &str>,
    usage: Usage,
    latency_ms: u32,
) -> sqlx::Result<()> {
    let Setup {
        connection,
        model,
        prompt,
    } = setup;
    let mut rates = None;
    if outcome.is_ok() {
        let mut conn = pool.acquire().await?;
        match pricing::find_rates(&mut conn, &connection.catalog_id, model).await {
            Ok(found) => rates = found,
            Err(error) => tracing::warn!(%error, "couldn't look up the model's price: the call is unpriced"),
        }
    }
    let cost = outcome.is_ok().then(|| pricing::cost(rates.as_ref(), &usage)).flatten();
    sqlx::query(
        "INSERT INTO trans_llm_calls (id, run_id, provider_id, provider, model, prompt_key, prompt_version_id, \
         prompt_version, prompt_digest, status, error, input_tokens, output_tokens, cache_read_tokens, \
         cache_write_tokens, cost_usd, pricing, latency_ms, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(db::new_id())
    .bind(run_id)
    .bind(&connection.provider_id)
    .bind(truncate(&connection.name, 160))
    .bind(model)
    .bind(&prompt.prompt_key)
    .bind(&prompt.id)
    .bind(prompt.version)
    .bind(&prompt.digest)
    .bind(if outcome.is_ok() { "ok" } else { "error" })
    .bind(outcome.err().map(|message| truncate(message, 255)))
    .bind(usage.input_tokens)
    .bind(usage.output_tokens)
    .bind(usage.cache_read_tokens)
    .bind(usage.cache_write_tokens)
    .bind(cost)
    .bind(rates.map(Json))
    .bind(latency_ms)
    .bind(Utc::now())
    .execute(pool)
    .await?;
    Ok(())
}

/// The error, safe to store and show: never the key. A refused request says why, in the
/// provider's own words, so a bad model id or an unsupported option can be told apart.
fn public_message(connection: &Connection, error: &genai::Error) -> String {
    let message = match error {
        genai::Error::RequiresApiKey { .. } | genai::Error::NoAuthData { .. } => {
            "enter the provider's API key in Configure → Providers".to_owned()
        }
        _ => match error.status() {
            Some(status) => {
                let mut message = format!("{} answered HTTP {}", connection.name, status.as_u16());
                if let Some(reason) = error_body(error).and_then(provider_reason) {
                    message.push_str(": ");
                    message.push_str(&reason);
                }
                message
            }
            None => error.to_string(),
        },
    };
    connection.scrub(&message)
}

/// The body of a refused request, as genai keeps it.
fn error_body(error: &genai::Error) -> Option<&str> {
    match error {
        genai::Error::HttpError { body, .. } => Some(body),
        genai::Error::WebModelCall { webc_error, .. } | genai::Error::WebAdapterCall { webc_error, .. } => {
            match webc_error {
                genai::webc::Error::ResponseFailedStatus { body, .. } => Some(body),
                _ => None,
            }
        }
        _ => None,
    }
}

/// Why a provider refused a request: the message in its JSON error (OpenAI, Anthropic and
/// Gemini nest it under `error`, Bedrock doesn't), else the start of the body, on one line.
fn provider_reason(body: &str) -> Option<String> {
    let found = serde_json::from_str::<Value>(body).ok().and_then(|json| {
        let error = json.get("error").unwrap_or(&json);
        [
            error.get("message"),
            error.get("Message"),
            json.get("message"),
            json.get("Message"),
            Some(error),
        ]
        .into_iter()
        .flatten()
        .find_map(Value::as_str)
        .map(str::to_owned)
    });
    let reason = found.unwrap_or_else(|| body.to_owned());
    let reason = reason.split_whitespace().collect::<Vec<_>>().join(" ");
    (!reason.is_empty()).then(|| truncate(&reason, 300))
}

/// Rate limits and overloaded or failing servers: the provider didn't process the request.
pub fn retryable(status: u16) -> bool {
    matches!(status, 429 | 500 | 502 | 503 | 504)
}

fn count(tokens: Option<i32>) -> u32 {
    u32::try_from(tokens.unwrap_or_default()).unwrap_or_default()
}

/// At most `max` characters, the last one "…" when it had to be cut: it fits a
/// `VARCHAR(max)` column.
pub fn truncate(text: &str, max: usize) -> String {
    if text.chars().nth(max).is_none() {
        return text.to_owned();
    }
    if max == 0 {
        return String::new();
    }
    let keep = text.char_indices().nth(max.saturating_sub(1)).map_or(0, |(at, _)| at);
    format!("{}…", &text[..keep])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connection(kind: &str, base_url: &str) -> Connection {
        Connection {
            provider_id: None,
            name: "Test".into(),
            kind: kind.into(),
            protocol: "chat".into(),
            base_url: base_url.into(),
            region: "eu-west-1".into(),
            catalog_id: String::new(),
            api_key: Some("sk-secret-key".into()),
        }
    }

    #[test]
    fn a_refused_request_says_why_in_the_providers_words() {
        assert_eq!(
            provider_reason(r#"{"error":{"message":"Function tools with reasoning_effort are not supported for gpt-6-luna in /v1/chat/completions. Please use /v1/responses instead.","type":"invalid_request_error"}}"#).as_deref(),
            Some("Function tools with reasoning_effort are not supported for gpt-6-luna in /v1/chat/completions. Please use /v1/responses instead.")
        );
        assert_eq!(
            provider_reason(r#"{"message":"The provided model identifier is invalid."}"#).as_deref(),
            Some("The provided model identifier is invalid.")
        );
        assert_eq!(
            provider_reason(r#"{"error":"model not found"}"#).as_deref(),
            Some("model not found")
        );
        assert_eq!(
            provider_reason("<html>\n  Bad   gateway\n</html>").as_deref(),
            Some("<html> Bad gateway </html>")
        );
        assert_eq!(provider_reason("  "), None);
        assert_eq!(provider_reason(&"x".repeat(500)).map(|r| r.chars().count()), Some(300));
    }

    #[test]
    fn a_refusal_names_the_reason_and_hides_the_key() {
        let refused = |body: &str| genai::Error::HttpError {
            status: reqwest::StatusCode::BAD_REQUEST,
            canonical_reason: "Bad Request".into(),
            body: body.into(),
            headers: Box::default(),
        };
        let openai = connection("openai", "");
        let body = r#"{"error":{"message":"Function tools with reasoning_effort are not supported for gpt-6-luna in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'."}}"#;
        assert_eq!(
            public_message(&openai, &refused(body)),
            "Test answered HTTP 400: Function tools with reasoning_effort are not supported for gpt-6-luna in \
             /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'."
        );
        // That refusal sends an OpenAI chat connection to Responses; nothing else does.
        assert!(openai.sent_to_responses(&refused(body)));
        assert!(!openai.on_responses().sent_to_responses(&refused(body)));
        assert!(!connection("anthropic", "").sent_to_responses(&refused(body)));
        assert!(!openai.sent_to_responses(&refused(r#"{"error":{"message":"The model `gpt-9` does not exist"}}"#)));
        let throttled = genai::Error::HttpError {
            status: reqwest::StatusCode::TOO_MANY_REQUESTS,
            canonical_reason: "Too Many Requests".into(),
            body: body.into(),
            headers: Box::default(),
        };
        assert!(!openai.sent_to_responses(&throttled));
        assert_eq!(openai.on_responses().adapter("gpt-6-luna"), AdapterKind::OpenAIResp);
        assert_eq!(
            openai.remembered("gpt-6-luna"),
            ("https://api.openai.com/v1/".into(), "gpt-6-luna".into())
        );
        let leaky = r#"{"error":{"message":"Incorrect API key provided: sk-secret-key"}}"#;
        assert_eq!(
            public_message(&openai, &refused(leaky)),
            "Test answered HTTP 400: Incorrect API key provided: ***"
        );
        assert_eq!(public_message(&openai, &refused("")), "Test answered HTTP 400");
    }

    #[test]
    fn each_kind_has_its_endpoint_and_adapter() {
        let openai = connection("openai", "");
        assert_eq!(openai.endpoint(), "https://api.openai.com/v1/");
        assert_eq!(openai.adapter("gpt-5.4"), AdapterKind::OpenAI);
        let mut responses = connection("openai", "https://example.test/v1");
        responses.protocol = "responses".into();
        assert_eq!(responses.endpoint(), "https://example.test/v1/");
        assert_eq!(responses.adapter("gpt-5.4"), AdapterKind::OpenAIResp);
        let claude = connection("anthropic", "https://res.services.ai.azure.com/anthropic");
        assert_eq!(claude.endpoint(), "https://res.services.ai.azure.com/anthropic/v1/");
        assert_eq!(connection("anthropic", "").endpoint(), "https://api.anthropic.com/v1/");
        assert_eq!(connection("google", "").adapter("gemini-3-flash"), AdapterKind::Gemini);
        let bedrock = connection("bedrock", "");
        assert_eq!(bedrock.endpoint(), "https://bedrock-runtime.eu-west-1.amazonaws.com/");
        assert_eq!(bedrock.adapter("anthropic.claude"), AdapterKind::BedrockApi);
    }

    #[test]
    fn keys_never_reach_messages() {
        let openai = connection("openai", "");
        assert_eq!(openai.scrub("bad key sk-secret-key"), "bad key ***");
        assert!(format!("{openai:?}").contains("***") && !format!("{openai:?}").contains("sk-secret"));
        let mut keyless = connection("anthropic", "");
        keyless.api_key = None;
        assert!(keyless.key().is_err());
        keyless.kind = "openai".into();
        assert_eq!(keyless.key(), Ok("not-needed"));
    }

    #[test]
    fn only_unprocessed_requests_are_retried() {
        assert!(retryable(429) && retryable(503));
        assert!(!retryable(400) && !retryable(401) && !retryable(404));
    }

    #[test]
    fn text_models_are_kept() {
        assert!(NOT_TEXT.is_match("text-embedding-3-large") && NOT_TEXT.is_match("gpt-image-1"));
        assert!(!NOT_TEXT.is_match("gpt-5.4-mini"));
    }

    #[test]
    fn truncation_keeps_whole_characters_within_the_limit() {
        assert_eq!(truncate("héllo", 3), "hé…");
        assert_eq!(truncate("héllo", 5), "héllo");
        assert_eq!(truncate("hi", 5), "hi");
        assert_eq!(truncate("hi", 0), "");
        for max in [160, 255, 300, 400, 500] {
            assert_eq!(truncate(&"é".repeat(max + 40), max).chars().count(), max);
        }
    }
}
