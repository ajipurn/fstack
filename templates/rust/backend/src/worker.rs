//! Agent workers: tasks in the API process that claim queued runs (and runs whose worker
//! stopped) with a lease, advance them, and write down how far they got.

use std::time::Duration;

use chrono::{TimeDelta, Utc};
use sqlx::MySqlPool;

use crate::AppState;
use crate::agent::{self, Journal, Outcome, StepError};
use crate::llm::truncate;
use crate::{db, setup};

/// A run whose lease runs out (its worker crashed or was stopped) is picked up again.
const LEASE: TimeDelta = TimeDelta::seconds(45);
const HEARTBEAT: Duration = Duration::from_secs(15);
const POLL: Duration = Duration::from_secs(1);

struct Claimed {
    id: String,
    question: String,
    /// The provider, model and prompt version it was queued with (NULL for older runs).
    provider_id: Option<String>,
    model: Option<String>,
    prompt_version_id: Option<String>,
    lease: String,
}

pub fn spawn(state: &AppState) {
    for _ in 0..state.config.agent_workers {
        tokio::spawn(work(state.clone()));
    }
}

async fn work(state: AppState) {
    loop {
        match claim(&state.pool).await {
            Ok(Some(run)) => advance(&state, run).await,
            Ok(None) => {
                let _ = tokio::time::timeout(POLL, state.wake.notified()).await;
            }
            Err(error) => {
                tracing::warn!(%error, "couldn't claim an agent run");
                tokio::time::sleep(POLL).await;
            }
        }
    }
}

async fn claim(pool: &MySqlPool) -> sqlx::Result<Option<Claimed>> {
    let now = Utc::now();
    let mut tx = pool.begin().await?;
    type Row = (String, String, Option<String>, Option<String>, Option<String>);
    let run: Option<Row> = sqlx::query_as(
        "SELECT id, question, provider_id, model, prompt_version_id FROM trans_agent_runs \
         WHERE status = 'queued' OR (status = 'running' AND leased_until < ?) \
         ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED",
    )
    .bind(now)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((id, question, provider_id, model, prompt_version_id)) = run else {
        tx.rollback().await?;
        return Ok(None);
    };

    let lease = db::new_id();
    sqlx::query(
        "UPDATE trans_agent_runs SET status = 'running', lease_token = ?, leased_until = ?, updated_at = ? WHERE id = ?",
    )
    .bind(&lease)
    .bind(now + LEASE)
    .bind(now)
    .bind(&id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Some(Claimed {
        id,
        question,
        provider_id,
        model,
        prompt_version_id,
        lease,
    }))
}

async fn advance(state: &AppState, run: Claimed) {
    let heartbeat = tokio::spawn(renew(state.pool.clone(), run.id.clone(), run.lease.clone()));
    let outcome = match load(state, &run).await {
        Ok((setup, mut journal)) => agent::advance(&state.llm, &setup, &mut journal, &run.question).await,
        Err(error) => Err(error),
    };
    heartbeat.abort();

    if let Err(error) = finish(&state.pool, &run, outcome).await {
        tracing::warn!(run = %run.id, %error, "couldn't save how far the run got; its lease will run out and it resumes");
    }
}

/// The run's provider (its key decrypted), model, prompt version and journal.
async fn load(state: &AppState, run: &Claimed) -> Result<(crate::llm::Setup, Journal), StepError> {
    let mut conn = state.pool.acquire().await?;
    let setup = setup::for_run(
        &mut conn,
        &state.cipher,
        run.provider_id.as_deref(),
        run.model.as_deref(),
        run.prompt_version_id.as_deref(),
    )
    .await
    // A database hiccup is tried again; a key that won't decrypt fails the run.
    .map_err(|error| match error.status {
        axum::http::StatusCode::SERVICE_UNAVAILABLE => StepError::Retry(error.detail),
        _ => StepError::Fatal(error.detail),
    })?
    .map_err(StepError::Fatal)?;
    drop(conn);
    let journal = Journal::load(&state.pool, &run.id, &run.lease).await?;
    Ok((setup, journal))
}

async fn finish(pool: &MySqlPool, run: &Claimed, outcome: Result<Outcome, StepError>) -> sqlx::Result<()> {
    let now = Utc::now();
    let query = match outcome {
        Ok(Outcome::Completed { answer, turns }) => sqlx::query(
            "UPDATE trans_agent_runs SET status = 'completed', answer = ?, turns = ?, error = NULL, \
             approval_label = NULL, awaiting = NULL, finished_at = ?, \
             lease_token = NULL, leased_until = NULL, updated_at = ? WHERE id = ? AND lease_token = ?",
        )
        .bind(answer)
        .bind(turns)
        .bind(now),
        Ok(Outcome::Waiting { label, awaiting, turns }) => {
            tracing::info!(run = %run.id, %label, "waiting for approval");
            sqlx::query(
                "UPDATE trans_agent_runs SET status = 'waiting', approval_label = ?, awaiting = ?, turns = ?, \
                 lease_token = NULL, leased_until = NULL, updated_at = ? WHERE id = ? AND lease_token = ?",
            )
            .bind(label)
            .bind(awaiting)
            .bind(turns)
        }
        Err(StepError::Fatal(reason)) => {
            tracing::warn!(run = %run.id, %reason, "agent run failed");
            sqlx::query(
                "UPDATE trans_agent_runs SET status = 'failed', error = ?, approval_label = NULL, awaiting = NULL, \
                 finished_at = ?, lease_token = NULL, leased_until = NULL, updated_at = ? WHERE id = ? AND lease_token = ?",
            )
            .bind(truncate(&reason, 500))
            .bind(now)
        }
        // Back in the queue: the next claim replays the journal and carries on.
        Err(StepError::Retry(reason)) => {
            tracing::warn!(run = %run.id, %reason, "agent run will be tried again");
            tokio::time::sleep(POLL).await;
            sqlx::query(
                "UPDATE trans_agent_runs SET status = 'queued', \
                 lease_token = NULL, leased_until = NULL, updated_at = ? WHERE id = ? AND lease_token = ?",
            )
        }
        Err(StepError::LeaseLost) => return Ok(()),
    };
    query.bind(now).bind(&run.id).bind(&run.lease).execute(pool).await?;
    Ok(())
}

async fn renew(pool: MySqlPool, id: String, lease: String) {
    loop {
        tokio::time::sleep(HEARTBEAT).await;
        let now = Utc::now();
        let renewed = sqlx::query("UPDATE trans_agent_runs SET leased_until = ? WHERE id = ? AND lease_token = ?")
            .bind(now + LEASE)
            .bind(&id)
            .bind(&lease)
            .execute(&pool)
            .await;
        if let Err(error) = renewed {
            tracing::warn!(run = %id, %error, "couldn't renew the run's lease");
        }
    }
}
