pub mod agent;
pub mod auth;
pub mod config;
pub mod db;
pub mod error;
pub mod llm;
pub mod routes;
pub mod tools;
pub mod worker;

use std::sync::Arc;

use axum::Router;
use axum::middleware;
use axum::routing::{get, post};
use sqlx::MySqlPool;
use tokio::sync::Notify;
use tower_http::limit::RequestBodyLimitLayer;
use tower_http::trace::TraceLayer;

use crate::config::Config;
use crate::error::ApiError;
use crate::llm::Llm;

#[derive(Clone)]
pub struct AppState {
    pub pool: MySqlPool,
    pub config: Arc<Config>,
    pub llm: Arc<Llm>,
    /// Wakes an idle agent worker when a run is queued or approved.
    pub wake: Arc<Notify>,
}

impl AppState {
    pub fn new(pool: MySqlPool, config: Config) -> anyhow::Result<Self> {
        let llm = Llm::new(&config.llm)?;
        Ok(Self {
            pool,
            config: Arc::new(config),
            llm: Arc::new(llm),
            wake: Arc::new(Notify::new()),
        })
    }
}

pub fn router(state: AppState) -> Router {
    let signed_in = Router::new()
        .route("/api/auth/me", get(auth::me))
        .route("/api/auth/logout", post(auth::logout))
        .route("/api/agent", get(routes::agent))
        .route("/api/agent/runs", get(routes::list_runs).post(routes::create_run))
        .route("/api/agent/runs/{id}", get(routes::show_run))
        .route("/api/agent/runs/{id}/approval", post(routes::decide))
        .route("/api/usage/summary", get(routes::usage_summary))
        .route("/api/usage/calls", get(routes::usage_calls))
        .route("/api/settings", get(routes::settings).put(routes::update_settings))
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
