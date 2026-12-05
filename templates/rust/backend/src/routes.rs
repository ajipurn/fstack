pub mod configure;

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, Method, StatusCode};
use chrono::{DateTime, NaiveDate, NaiveTime, TimeDelta, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::MySqlPool;

use crate::AppState;
use crate::agent::{Decision, approval_step};
use crate::auth;
use crate::error::{ApiError, ApiResult, Body};
use crate::{db, setup};

const MAX_QUESTION: usize = 2000;

/// Up, and how the agent workers are doing. They run inside this process
/// (`APP_AGENT_WORKERS`, at least one), so they're online whenever it answers.
/// Anyone may ask, as a probe: without a valid session or key the answer is only
/// `{ "status": "ok" }`, after the same database check. The environment and the
/// queue are for the signed-in dashboard and scripts holding the key.
pub async fn health(State(state): State<AppState>, method: Method, headers: HeaderMap) -> ApiResult<Json<Value>> {
    let counts: Vec<(String, i64)> = sqlx::query_as(
        "SELECT status, COUNT(*) FROM trans_agent_runs WHERE status IN ('queued', 'running') GROUP BY status",
    )
    .fetch_all(&state.pool)
    .await?;
    if auth::optional_actor(&state, &headers, &method).await?.is_none() {
        return Ok(Json(json!({ "status": "ok" })));
    }
    let count = |status: &str| counts.iter().find(|(s, _)| s == status).map_or(0, |(_, n)| *n);
    let workers = state.config.agent_workers;
    Ok(Json(json!({
        "status": "ok",
        "ok": true,
        "environment": state.config.environment.as_str(),
        "worker": {
            "online": workers > 0,
            "workers": workers,
            "queued": count("queued"),
            "running": count("running"),
        },
    })))
}

// ── agent ────────────────────────────────────────────────────────────────────

/// The provider, model and prompt version new runs use, or what to set up first.
pub async fn agent(State(state): State<AppState>) -> ApiResult<Json<setup::Info>> {
    Ok(Json(setup::info(&mut *state.pool.acquire().await?).await?))
}

/// Choose the provider and model new runs use, for the whole workspace.
pub async fn choose_agent_model(
    State(state): State<AppState>,
    Body(body): Body<setup::ChoiceInput>,
) -> ApiResult<Json<setup::Info>> {
    Ok(Json(setup::choose(&mut *state.pool.acquire().await?, body).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewRun {
    question: String,
    /// A provider (id or name) and model other than the agent's, for this run only.
    #[serde(default)]
    provider: Option<String>,
    #[serde(default)]
    model: Option<String>,
}

pub async fn create_run(
    State(state): State<AppState>,
    Body(body): Body<NewRun>,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let question = body.question.trim();
    if question.is_empty() || question.chars().count() > MAX_QUESTION {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            format!("Ask a question of 1 to {MAX_QUESTION} characters."),
        ));
    }
    let resolved = setup::resolve(
        &mut *state.pool.acquire().await?,
        body.provider.as_deref(),
        body.model.as_deref(),
    )
    .await?
    .map_err(ApiError::unprocessable)?;

    let id = db::new_id();
    let now = Utc::now();
    sqlx::query(
        "INSERT INTO trans_agent_runs (id, question, status, provider_id, model, prompt_version_id, created_at, updated_at) \
         VALUES (?, ?, 'queued', ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(question)
    .bind(&resolved.provider.id)
    .bind(&resolved.model)
    .bind(&resolved.prompt.id)
    .bind(now)
    .bind(now)
    .execute(&state.pool)
    .await?;
    state.wake.notify_one();

    Ok((StatusCode::CREATED, Json(json!({ "id": id }))))
}

#[derive(Serialize, sqlx::FromRow)]
pub struct RunSummary {
    id: String,
    question: String,
    status: String,
    created_at: DateTime<Utc>,
    finished_at: Option<DateTime<Utc>>,
}

pub async fn list_runs(State(state): State<AppState>) -> ApiResult<Json<Vec<RunSummary>>> {
    let runs = sqlx::query_as(
        "SELECT id, question, status, created_at, finished_at FROM trans_agent_runs ORDER BY created_at DESC LIMIT 20",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(runs))
}

#[derive(Serialize, sqlx::FromRow)]
pub struct Run {
    id: String,
    question: String,
    status: String,
    answer: Option<String>,
    error: Option<String>,
    awaiting: Option<String>,
    turns: u32,
    /// What it was queued with; NULL for runs from before providers were configured here.
    provider: Option<String>,
    model: Option<String>,
    prompt_version: Option<u32>,
    created_at: DateTime<Utc>,
    finished_at: Option<DateTime<Utc>>,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct Step {
    name: String,
    kind: String,
    /// The recorded result, a JSON document, sent as JSON rather than as a string.
    #[serde(serialize_with = "as_json")]
    output: String,
    tries: u32,
    started_at: DateTime<Utc>,
    finished_at: DateTime<Utc>,
}

fn as_json<S: serde::Serializer>(output: &str, serializer: S) -> Result<S::Ok, S::Error> {
    let value: Value = serde_json::from_str(output).unwrap_or_else(|_| Value::String(output.to_owned()));
    value.serialize(serializer)
}

#[derive(Serialize, sqlx::FromRow)]
pub struct RunUsage {
    calls: i64,
    input_tokens: i64,
    output_tokens: i64,
    cost_usd: Option<f64>,
}

#[derive(Serialize)]
pub struct RunDetail {
    #[serde(flatten)]
    run: Run,
    steps: Vec<Step>,
    usage: RunUsage,
}

pub async fn show_run(State(state): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<RunDetail>> {
    let run: Run = sqlx::query_as(
        "SELECT r.id, r.question, r.status, r.answer, r.error, r.awaiting, r.turns, p.name AS provider, r.model, \
         v.version AS prompt_version, r.created_at, r.finished_at FROM trans_agent_runs r \
         LEFT JOIN master_providers p ON p.id = r.provider_id \
         LEFT JOIN master_prompt_versions v ON v.id = r.prompt_version_id WHERE r.id = ?",
    )
    .bind(&id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(ApiError::not_found)?;
    let steps = sqlx::query_as(
        "SELECT name, kind, output, tries, started_at, finished_at FROM trans_agent_steps WHERE run_id = ? ORDER BY id",
    )
    .bind(&id)
    .fetch_all(&state.pool)
    .await?;
    let usage = sqlx::query_as(
        "SELECT COUNT(*) AS calls, CAST(COALESCE(SUM(input_tokens), 0) AS SIGNED) AS input_tokens, \
         CAST(COALESCE(SUM(output_tokens), 0) AS SIGNED) AS output_tokens, SUM(cost_usd) AS cost_usd \
         FROM trans_llm_calls WHERE run_id = ?",
    )
    .bind(&id)
    .fetch_one(&state.pool)
    .await?;
    Ok(Json(RunDetail { run, steps, usage }))
}

#[derive(Deserialize)]
pub struct NewDecision {
    decision: Decision,
}

/// Approve or reject the tool call a waiting run asks about; the run then carries on.
pub async fn decide(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Body(body): Body<NewDecision>,
) -> ApiResult<Json<Value>> {
    let mut tx = state.pool.begin().await?;
    let run: Option<(String, Option<String>)> =
        sqlx::query_as("SELECT status, approval_label FROM trans_agent_runs WHERE id = ? FOR UPDATE")
            .bind(&id)
            .fetch_optional(&mut *tx)
            .await?;
    let (status, label) = run.ok_or_else(ApiError::not_found)?;
    let Some(label) = label.filter(|_| status == "waiting") else {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "This run isn't waiting for an approval.",
        ));
    };

    let now = Utc::now();
    let decision = serde_json::to_string(&body.decision).expect("a decision serializes");
    sqlx::query(
        "INSERT INTO trans_agent_steps (run_id, name, kind, output, tries, started_at, finished_at) \
         VALUES (?, ?, 'approval', ?, 1, ?, ?)",
    )
    .bind(&id)
    .bind(approval_step(&label))
    .bind(decision)
    .bind(now)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE trans_agent_runs SET status = 'queued', approval_label = NULL, awaiting = NULL, updated_at = ? WHERE id = ?",
    )
    .bind(now)
    .bind(&id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    state.wake.notify_one();

    Ok(Json(json!({ "status": "queued" })))
}

// ── settings ─────────────────────────────────────────────────────────────────

/// Where the dashboard puts its navigation: a header with tabs, or a sidebar.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum NavPosition {
    Top,
    Side,
}

/// Workspace-wide preferences (Configure → Layout), the same for everyone who signs in.
#[derive(Serialize)]
pub struct Settings {
    nav_position: NavPosition,
}

/// What `PUT /api/settings` may change; a field left out keeps its value.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SettingsUpdate {
    nav_position: Option<NavPosition>,
}

/// Each setting's default, overlaid with the rows `sys_settings` has. A row whose
/// value no longer parses (a setting whose options changed) reads as the default.
async fn load_settings(pool: &MySqlPool) -> ApiResult<Settings> {
    let rows: Vec<(String, String)> = sqlx::query_as("SELECT name, CAST(value AS CHAR) FROM sys_settings")
        .fetch_all(pool)
        .await?;
    let mut settings = Settings {
        nav_position: NavPosition::Top,
    };
    for (name, value) in rows {
        if name == "nav_position"
            && let Ok(position) = serde_json::from_str(&value)
        {
            settings.nav_position = position;
        }
    }
    Ok(settings)
}

pub async fn settings(State(state): State<AppState>) -> ApiResult<Json<Settings>> {
    Ok(Json(load_settings(&state.pool).await?))
}

pub async fn update_settings(
    State(state): State<AppState>,
    Body(body): Body<SettingsUpdate>,
) -> ApiResult<Json<Settings>> {
    if let Some(position) = body.nav_position {
        let value = serde_json::to_string(&position).expect("a position serializes");
        let now = Utc::now();
        sqlx::query(
            "INSERT INTO sys_settings (name, value, updated_at) VALUES ('nav_position', ?, ?) \
             ON DUPLICATE KEY UPDATE value = ?, updated_at = ?",
        )
        .bind(&value)
        .bind(now)
        .bind(&value)
        .bind(now)
        .execute(&state.pool)
        .await?;
    }
    Ok(Json(load_settings(&state.pool).await?))
}

// ── usage ────────────────────────────────────────────────────────────────────

#[derive(Serialize, sqlx::FromRow)]
pub struct Totals {
    calls: i64,
    errors: i64,
    unpriced: i64,
    input_tokens: i64,
    output_tokens: i64,
    cost_usd: Option<f64>,
    avg_latency_ms: Option<f64>,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct Day {
    day: NaiveDate,
    calls: i64,
    tokens: i64,
    cost_usd: Option<f64>,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct ModelUsage {
    provider: String,
    model: String,
    calls: i64,
    errors: i64,
    tokens: i64,
    cost_usd: Option<f64>,
    avg_latency_ms: Option<f64>,
}

#[derive(Serialize)]
pub struct Summary {
    #[serde(flatten)]
    totals: Totals,
    /// Every day of the range, oldest first; a day without calls has zeros.
    days: Vec<Day>,
    by_model: Vec<ModelUsage>,
}

#[derive(Deserialize)]
pub struct Range {
    /// How many days back, today included (UTC): 1 to 365, 30 when left out.
    days: Option<i64>,
}

pub async fn usage_summary(State(state): State<AppState>, Query(range): Query<Range>) -> ApiResult<Json<Summary>> {
    let days = range.days.unwrap_or(30).clamp(1, 365);
    let first = Utc::now().date_naive() - TimeDelta::days(days - 1);
    let since = first.and_time(NaiveTime::MIN).and_utc();

    let totals = sqlx::query_as(
        "SELECT COUNT(*) AS calls, \
         CAST(COALESCE(SUM(status = 'error'), 0) AS SIGNED) AS errors, \
         CAST(COALESCE(SUM(status = 'ok' AND cost_usd IS NULL), 0) AS SIGNED) AS unpriced, \
         CAST(COALESCE(SUM(input_tokens), 0) AS SIGNED) AS input_tokens, \
         CAST(COALESCE(SUM(output_tokens), 0) AS SIGNED) AS output_tokens, \
         SUM(cost_usd) AS cost_usd, CAST(AVG(latency_ms) AS DOUBLE) AS avg_latency_ms \
         FROM trans_llm_calls WHERE created_at >= ?",
    )
    .bind(since)
    .fetch_one(&state.pool)
    .await?;
    let rows: Vec<Day> = sqlx::query_as(
        "SELECT DATE(created_at) AS day, COUNT(*) AS calls, \
         CAST(COALESCE(SUM(input_tokens + output_tokens), 0) AS SIGNED) AS tokens, SUM(cost_usd) AS cost_usd \
         FROM trans_llm_calls WHERE created_at >= ? GROUP BY DATE(created_at) ORDER BY day",
    )
    .bind(since)
    .fetch_all(&state.pool)
    .await?;
    let mut by_day: HashMap<NaiveDate, Day> = rows.into_iter().map(|row| (row.day, row)).collect();
    let days = (0..days)
        .map(|offset| {
            let day = first + TimeDelta::days(offset);
            by_day.remove(&day).unwrap_or(Day {
                day,
                calls: 0,
                tokens: 0,
                cost_usd: None,
            })
        })
        .collect();
    let by_model = sqlx::query_as(
        "SELECT provider, model, COUNT(*) AS calls, \
         CAST(COALESCE(SUM(status = 'error'), 0) AS SIGNED) AS errors, \
         CAST(COALESCE(SUM(input_tokens + output_tokens), 0) AS SIGNED) AS tokens, \
         SUM(cost_usd) AS cost_usd, CAST(AVG(latency_ms) AS DOUBLE) AS avg_latency_ms \
         FROM trans_llm_calls WHERE created_at >= ? \
         GROUP BY provider, model ORDER BY cost_usd DESC, calls DESC LIMIT 20",
    )
    .bind(since)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(Summary { totals, days, by_model }))
}

#[derive(Serialize, sqlx::FromRow)]
pub struct Call {
    id: String,
    run_id: Option<String>,
    provider: String,
    model: String,
    status: String,
    error: Option<String>,
    input_tokens: u32,
    output_tokens: u32,
    cache_read_tokens: u32,
    cost_usd: Option<f64>,
    latency_ms: u32,
    created_at: DateTime<Utc>,
}

#[derive(Deserialize)]
pub struct CallsQuery {
    limit: Option<u32>,
    /// `ok` or `error`; anything else lists both.
    status: Option<String>,
}

pub async fn usage_calls(State(state): State<AppState>, Query(query): Query<CallsQuery>) -> ApiResult<Json<Vec<Call>>> {
    let status = query.status.filter(|status| status == "ok" || status == "error");
    let calls = sqlx::query_as(
        "SELECT id, run_id, provider, model, status, error, input_tokens, output_tokens, cache_read_tokens, \
         cost_usd, latency_ms, created_at FROM trans_llm_calls \
         WHERE (? IS NULL OR status = ?) ORDER BY created_at DESC LIMIT ?",
    )
    .bind(&status)
    .bind(&status)
    .bind(query.limit.unwrap_or(50).clamp(1, 200))
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(calls))
}
