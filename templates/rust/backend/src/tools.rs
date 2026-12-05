//! What the agent can do. Tools that change something wait for a person's approval.

use chrono::Utc;
use genai::chat::{Tool, ToolCall};
use serde::Deserialize;
use serde_json::json;
use sqlx::MySqlPool;

use crate::agent::StepError;
use crate::llm::truncate;

#[derive(Deserialize)]
struct Note {
    text: String,
}

pub fn definitions() -> Vec<Tool> {
    let no_arguments = json!({ "type": "object", "properties": {} });

    vec![
        Tool::new("current_time")
            .with_description("The current date and time, in UTC.")
            .with_schema(no_arguments.clone()),
        Tool::new("usage_summary")
            .with_description("How many model calls this app has made, with their tokens and cost.")
            .with_schema(no_arguments),
        Tool::new("save_note")
            .with_description("Save a short note for the team. A person approves it before it is saved.")
            .with_schema(json!({
                "type": "object",
                "properties": { "text": { "type": "string", "description": "The note, in plain text" } },
                "required": ["text"]
            })),
    ]
}

pub fn needs_approval(call: &ToolCall) -> bool {
    call.fn_name == "save_note"
}

/// What a person approving the call is asked about.
pub fn describe(call: &ToolCall) -> String {
    match serde_json::from_value::<Note>(call.fn_arguments.clone()) {
        Ok(note) => format!("Save a note: “{}”", truncate(&note.text, 300)),
        Err(_) => truncate(&format!("{} {}", call.fn_name, call.fn_arguments), 400),
    }
}

/// Run the call and return what the model reads back. `step` names the journal step, so a
/// step that runs again (the worker stopped before recording it) changes nothing twice.
pub async fn run(pool: &MySqlPool, run_id: &str, step: &str, call: &ToolCall) -> Result<String, StepError> {
    match call.fn_name.as_str() {
        "current_time" => Ok(Utc::now().to_rfc3339()),
        "usage_summary" => usage_summary(pool).await,
        "save_note" => match serde_json::from_value::<Note>(call.fn_arguments.clone()) {
            Ok(note) => save_note(pool, run_id, step, &note.text).await,
            Err(error) => Ok(format!("The arguments were invalid: {error}")),
        },
        other => Ok(format!("There is no tool named {other}.")),
    }
}

async fn usage_summary(pool: &MySqlPool) -> Result<String, StepError> {
    let (calls, input, output, cost): (i64, i64, i64, Option<f64>) = sqlx::query_as(
        "SELECT COUNT(*), CAST(COALESCE(SUM(input_tokens), 0) AS SIGNED), \
         CAST(COALESCE(SUM(output_tokens), 0) AS SIGNED), SUM(cost_usd) FROM trans_llm_calls",
    )
    .fetch_one(pool)
    .await?;
    let cost = cost.map_or("unpriced".to_owned(), usd);
    Ok(format!(
        "{calls} model calls: {input} input tokens, {output} output tokens, {cost}."
    ))
}

/// Dollars as the model should repeat them: cents from a dollar up, else two significant
/// digits, so a fraction of a cent never reads as $0.0000.
fn usd(value: f64) -> String {
    if value == 0.0 {
        return "$0.00".into();
    }
    if value.abs() >= 1.0 {
        return format!("${value:.2}");
    }
    let decimals = (1 - value.abs().log10().floor() as i32).clamp(2, 12) as usize;
    let mut text = format!("{value:.decimals$}");
    // Zeros the rounding added go, down to cents.
    while text.ends_with('0') && text.len() - text.find('.').unwrap_or(text.len()) > 3 {
        text.pop();
    }
    format!("${text}")
}

async fn save_note(pool: &MySqlPool, run_id: &str, step: &str, text: &str) -> Result<String, StepError> {
    sqlx::query("INSERT IGNORE INTO trans_notes (run_id, step, body, created_at) VALUES (?, ?, ?, ?)")
        .bind(run_id)
        .bind(step)
        .bind(text)
        .bind(Utc::now())
        .execute(pool)
        .await?;
    let id: u64 = sqlx::query_scalar("SELECT id FROM trans_notes WHERE run_id = ? AND step = ?")
        .bind(run_id)
        .bind(step)
        .fetch_one(pool)
        .await?;
    Ok(format!("Saved note #{id}."))
}

#[cfg(test)]
mod tests {
    #[test]
    fn costs_keep_their_significant_digits() {
        assert_eq!(super::usd(0.0), "$0.00");
        assert_eq!(super::usd(0.000_08), "$0.00008");
        assert_eq!(super::usd(0.000_083_4), "$0.000083");
        assert_eq!(super::usd(0.0123), "$0.012");
        assert_eq!(super::usd(0.5), "$0.50");
        assert_eq!(super::usd(0.000_1), "$0.0001");
        assert_eq!(super::usd(12.345), "$12.35");
    }

    use super::*;

    fn call(name: &str, arguments: serde_json::Value) -> ToolCall {
        ToolCall {
            call_id: "call_1".into(),
            fn_name: name.into(),
            fn_arguments: arguments,
            thought_signatures: None,
        }
    }

    #[test]
    fn only_saving_a_note_needs_approval() {
        assert!(needs_approval(&call("save_note", json!({ "text": "hi" }))));
        assert!(!needs_approval(&call("current_time", json!({}))));
    }

    #[test]
    fn approvals_describe_the_note() {
        assert_eq!(
            describe(&call("save_note", json!({ "text": "Ship it" }))),
            "Save a note: “Ship it”"
        );
        assert!(describe(&call("save_note", json!({}))).starts_with("save_note"));
    }

    #[test]
    fn every_tool_has_an_object_schema() {
        for tool in definitions() {
            assert_eq!(tool.schema.unwrap()["type"], "object");
        }
    }
}
