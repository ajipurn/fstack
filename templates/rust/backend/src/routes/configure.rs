//! Configure → Providers, Models & pricing and Prompts. Handlers hold no rules of their own:
//! they pick the transaction and call providers.rs, pricing.rs and prompts.rs. A provider is
//! never called while a transaction is open.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::{Extension, Json};
use serde::Deserialize;

use crate::AppState;
use crate::auth::Actor;
use crate::error::{ApiError, ApiResult, Body};
use crate::pricing::{self, Listing, Price, Synced};
use crate::prompts::{self, Detail, Summary, Version};
use crate::providers::{self, Input, Probe, Provider};

// ── providers ────────────────────────────────────────────────────────────────

pub async fn list_providers(State(state): State<AppState>) -> ApiResult<Json<Vec<Provider>>> {
    Ok(Json(providers::list(&mut *state.pool.acquire().await?).await?))
}

/// The key is encrypted at rest and never returned. Prices for the provider's catalog load
/// after the save; a failure there leaves the provider saved (Models → Sync).
pub async fn create_provider(
    State(state): State<AppState>,
    Body(body): Body<Input>,
) -> ApiResult<(StatusCode, Json<Provider>)> {
    let checked = body.check()?;
    let mut tx = state.pool.begin().await?;
    let created = providers::create(&mut tx, &state.cipher, checked).await?;
    tx.commit().await?;
    pricing::load_missing(&state.pool, state.llm.http(), &state.config.models_dev_url).await;
    Ok((StatusCode::CREATED, Json(created)))
}

/// Send the `revision` you loaded: another save since answers 409. Blank key fields keep the
/// stored key, which only goes to the kind and base URL it was saved for.
pub async fn update_provider(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Body(body): Body<Input>,
) -> ApiResult<Json<Provider>> {
    let revision = body
        .revision
        .ok_or_else(|| ApiError::unprocessable("Send the provider's revision."))?;
    let checked = body.check()?;
    let mut tx = state.pool.begin().await?;
    let updated = providers::update(&mut tx, &state.cipher, &id, revision, checked).await?;
    tx.commit().await?;
    pricing::load_missing(&state.pool, state.llm.http(), &state.config.models_dev_url).await;
    Ok(Json(updated))
}

pub async fn delete_provider(State(state): State<AppState>, Path(id): Path<String>) -> ApiResult<StatusCode> {
    let mut tx = state.pool.begin().await?;
    providers::delete(&mut tx, &id).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Load the model list of a saved provider (`provider_id`) or a draft, spending no tokens. A
/// failed test is a 200 with `ok: false`; a saved provider keeps the result and the list.
pub async fn probe_provider(State(state): State<AppState>, Body(body): Body<Input>) -> ApiResult<Json<Probe>> {
    let provider_id = body.provider_id.clone();
    let checked = body.check()?;
    let deployments = checked.models.clone();
    let connection = {
        let mut conn = state.pool.acquire().await?;
        providers::probe_connection(&mut conn, &state.cipher, provider_id.as_deref(), &checked).await?
    };
    let probe = Probe::from_list(state.llm.list_models(&connection, &deployments).await);
    if let Some(id) = &connection.provider_id {
        providers::save_probe(&mut *state.pool.acquire().await?, id, &probe).await?;
    }
    Ok(Json(probe))
}

// ── model prices ─────────────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct ModelsQuery {
    #[serde(default)]
    catalog: String,
    #[serde(default)]
    q: String,
    limit: Option<u32>,
}

pub async fn models(State(state): State<AppState>, Query(query): Query<ModelsQuery>) -> ApiResult<Json<Listing>> {
    let mut conn = state.pool.acquire().await?;
    let listing = pricing::search(&mut conn, query.catalog.trim(), &query.q, query.limit.unwrap_or(100)).await?;
    Ok(Json(listing))
}

/// Reload the catalogs in use from models.dev. Prices set by hand stay.
pub async fn sync_prices(State(state): State<AppState>) -> ApiResult<Json<Synced>> {
    // The download happens outside the transaction.
    let data = pricing::fetch_catalog(state.llm.http(), &state.config.models_dev_url).await?;
    let mut tx = state.pool.begin().await?;
    let synced = pricing::sync(&mut tx, &data, None).await?;
    tx.commit().await?;
    Ok(Json(synced))
}

/// USD per million tokens. A models.dev sync never overwrites it.
pub async fn manual_price(State(state): State<AppState>, Body(body): Body<pricing::Manual>) -> ApiResult<Json<Price>> {
    let mut tx = state.pool.begin().await?;
    let price = pricing::set_manual(&mut tx, &body).await?;
    tx.commit().await?;
    Ok(Json(price))
}

// ── prompts ──────────────────────────────────────────────────────────────────

pub async fn list_prompts(State(state): State<AppState>) -> ApiResult<Json<Vec<Summary>>> {
    Ok(Json(prompts::list(&mut *state.pool.acquire().await?).await?))
}

/// Its first version is a draft: publish it before runs can use it.
pub async fn create_prompt(
    State(state): State<AppState>,
    Extension(actor): Extension<Actor>,
    Body(body): Body<prompts::Create>,
) -> ApiResult<(StatusCode, Json<Detail>)> {
    let mut tx = state.pool.begin().await?;
    let created = prompts::create(&mut tx, actor.via, body).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(created)))
}

pub async fn show_prompt(State(state): State<AppState>, Path(key): Path<String>) -> ApiResult<Json<Detail>> {
    Ok(Json(prompts::get(&mut *state.pool.acquire().await?, &key).await?))
}

/// Rename or describe a prompt.
pub async fn update_prompt(
    State(state): State<AppState>,
    Path(key): Path<String>,
    Body(body): Body<prompts::Meta>,
) -> ApiResult<Json<Detail>> {
    let mut tx = state.pool.begin().await?;
    let updated = prompts::update_meta(&mut tx, &key, body).await?;
    tx.commit().await?;
    Ok(Json(updated))
}

/// The prompt and its versions go; usage history keeps the prompt key.
pub async fn delete_prompt(State(state): State<AppState>, Path(key): Path<String>) -> ApiResult<StatusCode> {
    let mut tx = state.pool.begin().await?;
    prompts::delete(&mut tx, &key).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DraftStart {
    #[serde(default)]
    from_version_id: Option<String>,
}

/// Copies `from_version_id`, else the active version, else the newest. One draft at most.
pub async fn start_draft(
    State(state): State<AppState>,
    Extension(actor): Extension<Actor>,
    Path(key): Path<String>,
    Body(body): Body<DraftStart>,
) -> ApiResult<(StatusCode, Json<Detail>)> {
    let mut tx = state.pool.begin().await?;
    let from = body.from_version_id.filter(|id| !id.is_empty());
    let detail = prompts::start_draft(&mut tx, actor.via, &key, from.as_deref()).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(detail)))
}

pub async fn save_draft(
    State(state): State<AppState>,
    Path(key): Path<String>,
    Body(body): Body<prompts::DraftSave>,
) -> ApiResult<Json<Version>> {
    let mut tx = state.pool.begin().await?;
    let saved = prompts::save_draft(&mut tx, &key, body).await?;
    tx.commit().await?;
    Ok(Json(saved))
}

pub async fn discard_draft(State(state): State<AppState>, Path(key): Path<String>) -> ApiResult<StatusCode> {
    let mut tx = state.pool.begin().await?;
    prompts::discard_draft(&mut tx, &key).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Published versions never change and carry a SHA-256 digest of their text.
pub async fn publish(
    State(state): State<AppState>,
    Path(key): Path<String>,
    Body(body): Body<prompts::Publish>,
) -> ApiResult<Json<Detail>> {
    let mut tx = state.pool.begin().await?;
    let detail = prompts::publish(&mut tx, &key, body).await?;
    tx.commit().await?;
    Ok(Json(detail))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Activate {
    version_id: String,
}

/// Runs use the active version; activating an older one rolls back.
pub async fn activate(
    State(state): State<AppState>,
    Path(key): Path<String>,
    Body(body): Body<Activate>,
) -> ApiResult<Json<Detail>> {
    let mut tx = state.pool.begin().await?;
    let detail = prompts::activate(&mut tx, &key, &body.version_id).await?;
    tx.commit().await?;
    Ok(Json(detail))
}
