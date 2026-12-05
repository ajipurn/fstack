//! The agent loop, written to be durable: every model turn and tool call is a step whose
//! result goes into the run's journal (trans_agent_steps). Each time a worker picks the
//! run up, it replays the journal from the top: recorded steps return their results at once,
//! and the first step without a row does its work. So a crash, a restart or a deploy never
//! asks the model (or bills a turn) twice, and a run can wait days for an approval.

use std::collections::HashMap;
use std::future::Future;
use std::time::Duration;

use chrono::{DateTime, Utc};
use genai::chat::{ChatMessage, ToolResponse};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use sqlx::MySqlPool;

use crate::llm::{Llm, Reply, Setup};
use crate::{prompts, tools};

pub const MAX_TURNS: u32 = 8;
const MAX_TRIES: u32 = 3;
const BACKOFF: [Duration; 2] = [Duration::from_secs(2), Duration::from_secs(10)];

#[derive(Debug, thiserror::Error)]
pub enum StepError {
    /// Worth trying again: a rate limit, an overloaded provider, a database hiccup.
    #[error("{0}")]
    Retry(String),
    /// Fails the run.
    #[error("{0}")]
    Fatal(String),
    /// Another worker took the run over; this one stops without writing anything.
    #[error("the run's lease ran out")]
    LeaseLost,
}

impl From<sqlx::Error> for StepError {
    fn from(error: sqlx::Error) -> Self {
        Self::Retry(format!("database error: {error}"))
    }
}

/// A person's answer to a tool call waiting for approval.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Approved,
    Rejected,
}

#[derive(Debug, PartialEq)]
pub enum Outcome {
    Completed {
        answer: String,
        turns: u32,
    },
    /// The tool call labelled `label` ("turn.call", such as "1.2") waits for a decision.
    Waiting {
        label: String,
        awaiting: String,
        turns: u32,
    },
}

pub fn approval_step(label: &str) -> String {
    format!("approval {label}")
}

/// The person's question in the prompt version's user template, as `{{question}}`. A
/// template without that placeholder is followed by the question.
pub fn first_message(setup: &Setup, question: &str) -> String {
    let template = &setup.prompt.user_template;
    let rendered = prompts::render(template, &HashMap::from([("question", question)]));
    if setup.prompt.variables.0.iter().any(|name| name == "question") {
        rendered
    } else if rendered.trim().is_empty() {
        question.to_owned()
    } else {
        format!("{}\n\n{question}", rendered.trim_end())
    }
}

/// Advance the run as far as it goes: to its answer, or to a tool call that needs approval.
pub async fn advance(llm: &Llm, setup: &Setup, journal: &mut Journal, question: &str) -> Result<Outcome, StepError> {
    let (pool, run_id) = (journal.pool.clone(), journal.run_id.clone());
    let mut messages = vec![ChatMessage::user(first_message(setup, question))];

    for turn in 1..=MAX_TURNS {
        let reply: Reply = journal
            .step(format!("model turn {turn}"), "model", || {
                llm.reply(&pool, &run_id, setup, messages.clone())
            })
            .await?;

        if reply.tool_calls.is_empty() {
            let answer = reply.text.unwrap_or_default();
            return Ok(Outcome::Completed { answer, turns: turn });
        }

        messages.push(ChatMessage::from(reply.tool_calls.clone()));

        for (index, call) in reply.tool_calls.into_iter().enumerate() {
            let label = format!("{turn}.{}", index + 1);

            if tools::needs_approval(&call) {
                match journal.recorded::<Decision>(&approval_step(&label)) {
                    None => {
                        let awaiting = tools::describe(&call);
                        return Ok(Outcome::Waiting {
                            label,
                            awaiting,
                            turns: turn,
                        });
                    }
                    Some(Decision::Rejected) => {
                        let refusal = "The person rejected this action.";
                        messages.push(ChatMessage::from(ToolResponse::new(call.call_id, refusal)));
                        continue;
                    }
                    Some(Decision::Approved) => {}
                }
            }

            let name = format!("tool {label} {}", call.fn_name);
            let output: String = journal
                .step(name.clone(), "tool", || tools::run(&pool, &run_id, &name, &call))
                .await?;
            messages.push(ChatMessage::from(ToolResponse::new(call.call_id, output)));
        }
    }

    Err(StepError::Fatal(format!(
        "the agent had no answer after {MAX_TURNS} model turns"
    )))
}

/// The run's recorded steps, and the lease that lets this worker add to them.
pub struct Journal {
    pool: MySqlPool,
    run_id: String,
    lease: String,
    recorded: HashMap<String, String>,
}

impl Journal {
    pub async fn load(pool: &MySqlPool, run_id: &str, lease: &str) -> sqlx::Result<Self> {
        let rows: Vec<(String, String)> = sqlx::query_as("SELECT name, output FROM trans_agent_steps WHERE run_id = ?")
            .bind(run_id)
            .fetch_all(pool)
            .await?;
        Ok(Self {
            pool: pool.clone(),
            run_id: run_id.to_owned(),
            lease: lease.to_owned(),
            recorded: rows.into_iter().collect(),
        })
    }

    pub fn recorded<T: DeserializeOwned>(&self, name: &str) -> Option<T> {
        self.recorded
            .get(name)
            .and_then(|output| serde_json::from_str(output).ok())
    }

    /// Run `work` once and record its result under `name`, or return the recorded result.
    /// Retryable failures are tried again, up to three tries in all.
    pub async fn step<T, F, Fut>(&mut self, name: String, kind: &str, mut work: F) -> Result<T, StepError>
    where
        T: Serialize + DeserializeOwned,
        F: FnMut() -> Fut,
        Fut: Future<Output = Result<T, StepError>>,
    {
        if let Some(output) = self.recorded.get(&name) {
            return serde_json::from_str(output)
                .map_err(|error| StepError::Fatal(format!("the recorded `{name}` no longer reads back: {error}")));
        }

        let started = Utc::now();
        let mut tries = 0;
        let value = loop {
            tries += 1;
            match work().await {
                Ok(value) => break value,
                Err(StepError::Retry(reason)) if tries < MAX_TRIES => {
                    tracing::warn!(run = %self.run_id, step = %name, tries, %reason, "retrying step");
                    tokio::time::sleep(BACKOFF[tries as usize - 1]).await;
                }
                Err(StepError::Retry(reason)) => {
                    return Err(StepError::Fatal(format!("{name} failed after {tries} tries: {reason}")));
                }
                Err(other) => return Err(other),
            }
        };

        let output = serde_json::to_string(&value).map_err(|error| StepError::Fatal(error.to_string()))?;
        self.record(&name, kind, &output, tries, started).await?;
        self.recorded.insert(name, output);
        Ok(value)
    }

    /// Only the worker holding the lease can add a step.
    async fn record(
        &self,
        name: &str,
        kind: &str,
        output: &str,
        tries: u32,
        started: DateTime<Utc>,
    ) -> Result<(), StepError> {
        let inserted = sqlx::query(
            "INSERT INTO trans_agent_steps (run_id, name, kind, output, tries, started_at, finished_at) \
             SELECT id, ?, ?, ?, ?, ?, ? FROM trans_agent_runs WHERE id = ? AND lease_token = ?",
        )
        .bind(name)
        .bind(kind)
        .bind(output)
        .bind(tries)
        .bind(started)
        .bind(Utc::now())
        .bind(&self.run_id)
        .bind(&self.lease)
        .execute(&self.pool)
        .await?;
        if inserted.rows_affected() == 0 {
            return Err(StepError::LeaseLost);
        }
        Ok(())
    }
}
