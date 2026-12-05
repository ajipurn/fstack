use std::path::Path;

use anyhow::{Context, bail};
use app::config::Config;
use app::crypto::Cipher;
use app::llm::Llm;
use app::{AppState, db, router, seed, worker};
use tracing_subscriber::EnvFilter;

const USAGE: &str = concat!("usage: ", env!("CARGO_PKG_NAME"), " [serve | migrate]");

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    // `bun run dev` starts this from the project root; `cargo run` in backend/ from there.
    for env in ["backend/.env", ".env"] {
        if Path::new(env).is_file() {
            dotenvy::from_filename(env).with_context(|| format!("couldn't read {env}"))?;
            break;
        }
    }
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info,sqlx=warn")))
        .init();

    let config = Config::from_env()?;
    match std::env::args().nth(1).as_deref() {
        None | Some("serve") => serve(config).await,
        Some("migrate") => migrate(config).await,
        Some(other) => bail!("unknown command {other:?}\n{USAGE}"),
    }
}

/// Apply the migrations, then seed: prompts from backend/prompts, a provider from APP_LLM_*
/// when there is none, and the prices of the catalogs in use.
async fn migrate(config: Config) -> anyhow::Result<()> {
    db::migrate(&config.database_url)
        .await
        .context("couldn't migrate the database (is MySQL running? does APP_DATABASE_URL point at it?)")?;
    tracing::info!("the database is up to date");
    let pool = db::connect(&config.database_url).await?;
    let cipher = Cipher::from_config(&config)?;
    let llm = Llm::new()?;
    for line in seed::run(&pool, &config, &cipher, llm.http(), &seed::prompts_dir()).await? {
        tracing::info!("{line}");
    }
    pool.close().await;
    Ok(())
}

async fn serve(config: Config) -> anyhow::Result<()> {
    let pool = db::connect(&config.database_url)
        .await
        .context("couldn't connect to MySQL (is it running? does APP_DATABASE_URL point at it?)")?;
    sqlx::query("SELECT provider_id FROM trans_agent_runs LIMIT 1")
        .execute(&pool)
        .await
        .context("the database isn't migrated: run `bun run db:migrate`")?;

    let address = (config.host.clone(), config.port);
    let state = AppState::new(pool, config)?;
    worker::spawn(&state);

    let listener = tokio::net::TcpListener::bind(&address)
        .await
        .with_context(|| format!("couldn't listen on {}:{}", address.0, address.1))?;
    tracing::info!("API on http://{}:{}", address.0, address.1);
    axum::serve(listener, router(state))
        .with_graceful_shutdown(stopped())
        .await?;
    Ok(())
}

async fn stopped() {
    let _ = tokio::signal::ctrl_c().await;
}
