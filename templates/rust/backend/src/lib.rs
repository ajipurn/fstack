pub mod agent;
pub mod auth;
pub mod config;
pub mod crypto;
pub mod db;
pub mod error;
pub mod llm;
pub mod pricing;
pub mod prompts;
pub mod providers;
pub mod routes;
pub mod seed;
pub mod setup;
pub mod tools;
pub mod worker;

use std::sync::Arc;

use axum::Router;
use axum::middleware;
use axum::routing::{get, post, put};
use sqlx::MySqlPool;
use tokio::sync::Notify;
use tower_http::limit::RequestBodyLimitLayer;
use tower_http::trace::TraceLayer;

use crate::config::Config;
use crate::crypto::Cipher;
use crate::error::ApiError;
use crate::llm::Llm;
use crate::routes::configure;

#[derive(Clone)]
pub struct AppState {
    pub pool: MySqlPool,
    pub config: Arc<Config>,
    pub llm: Arc<Llm>,
    /// Encrypts and decrypts the provider keys.
    pub cipher: Arc<Cipher>,
    /// Wakes an idle agent worker when a run is queued or approved.
    pub wake: Arc<Notify>,
}

impl AppState {
    pub fn new(pool: MySqlPool, config: Config) -> anyhow::Result<Self> {
        let cipher = Cipher::from_config(&config)?;
        Ok(Self {
            pool,
            config: Arc::new(config),
            llm: Arc::new(Llm::new()?),
            cipher: Arc::new(cipher),
            wake: Arc::new(Notify::new()),
        })
    }
}

pub fn router(state: AppState) -> Router {
    let signed_in = Router::new()
        .route("/api/auth/me", get(auth::me))
        .route("/api/auth/logout", post(auth::logout))
        .route("/api/agent", get(routes::agent).put(routes::choose_agent_model))
        .route("/api/agent/runs", get(routes::list_runs).post(routes::create_run))
        .route("/api/agent/runs/{id}", get(routes::show_run))
        .route("/api/agent/runs/{id}/approval", post(routes::decide))
        .route("/api/usage/summary", get(routes::usage_summary))
        .route("/api/usage/calls", get(routes::usage_calls))
        .route("/api/settings", get(routes::settings).put(routes::update_settings))
        .route(
            "/api/providers",
            get(configure::list_providers).post(configure::create_provider),
        )
        .route("/api/providers/probe", post(configure::probe_provider))
        .route(
            "/api/providers/{id}",
            put(configure::update_provider).delete(configure::delete_provider),
        )
        .route("/api/models", get(configure::models))
        .route("/api/models/sync", post(configure::sync_prices))
        .route("/api/models/manual", put(configure::manual_price))
        .route(
            "/api/prompts",
            get(configure::list_prompts).post(configure::create_prompt),
        )
        .route(
            "/api/prompts/{key}",
            get(configure::show_prompt)
                .put(configure::update_prompt)
                .delete(configure::delete_prompt),
        )
        .route(
            "/api/prompts/{key}/draft",
            post(configure::start_draft)
                .put(configure::save_draft)
                .delete(configure::discard_draft),
        )
        .route("/api/prompts/{key}/draft/publish", post(configure::publish))
        .route("/api/prompts/{key}/activate", post(configure::activate))
        .route_layer(middleware::from_fn_with_state(state.clone(), auth::require_actor));

    Router::new()
        .route("/api/health", get(routes::health))
        .route("/api/auth/login", post(auth::login))
        .merge(signed_in)
        .fallback(|| async { ApiError::not_found() })
        .layer(RequestBodyLimitLayer::new(64 * 1024))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}
