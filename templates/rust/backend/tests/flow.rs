//! The API and the agent workers against a real MySQL and a scripted model. Runs when
//! TEST_DATABASE_URL points at a MySQL server whose user may create databases; each run
//! uses (and drops) a database of its own.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use app::auth::SESSION_COOKIE;
use app::config::Config;
use app::{AppState, db, router, worker};
use axum::body::Body;
use axum::extract::State;
use axum::http::{HeaderMap, Request, StatusCode, header};
use axum::routing::post;
use axum::{Json, Router};
use chrono::{TimeDelta, Utc};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use sqlx::MySql;
use sqlx::migrate::MigrateDatabase;
use tower::ServiceExt;

const KEY: &str = "test-access-key-that-is-long-enough-1234";
const BEARER: &str = "Bearer test-access-key-that-is-long-enough-1234";

#[tokio::test(flavor = "multi_thread")]
async fn the_agent_answers_asks_for_approval_and_records_usage() {
    let Ok(server) = std::env::var("TEST_DATABASE_URL") else {
        eprintln!("skipped: set TEST_DATABASE_URL to a mysql:// URL to run the MySQL integration test");
        return;
    };
    let url = format!(
        "{}/fstack_test_{}",
        server.rsplit_once('/').expect("a mysql:// URL").0,
        &db::new_id()[24..]
    );
    db::migrate(&url).await.expect("the test database migrates");

    let model = Model::start().await;
    let config = Config::from_vars(|name| {
        let value = match name {
            "APP_ACCESS_KEY" => KEY.to_owned(),
            "APP_DATABASE_URL" => url.clone(),
            "APP_LLM_MODEL" => "mock-model".into(),
            "APP_LLM_BASE_URL" => model.url.clone(),
            "APP_LLM_INPUT_RATE" => "1".into(),
            "APP_LLM_OUTPUT_RATE" => "2".into(),
            _ => return None,
        };
        Some(value)
    })
    .unwrap();
    let state = AppState::new(db::connect(&url).await.unwrap(), config).unwrap();
    worker::spawn(&state);
    let api = Api {
        app: router(state.clone()),
    };

    signing_in_guards_the_api(&api).await;
    tools_run_without_approval(&api).await;
    a_note_is_saved_once_a_person_approves_it(&api, &state, &model).await;
    a_rejected_note_is_never_saved(&api, &state).await;
    a_run_whose_worker_stopped_is_picked_up_again(&api, &state).await;
    usage_counts_every_model_call(&api).await;
    health_reports_the_workers(&api, &state).await;
    settings_are_shared_by_the_workspace(&api).await;

    state.pool.close().await;
    let (status, _, _) = api.call("GET", "/api/health", None, &[]).await;
    assert_eq!(
        status,
        StatusCode::SERVICE_UNAVAILABLE,
        "the probe fails without the database"
    );
    MySql::drop_database(&url).await.unwrap();
}

async fn signing_in_guards_the_api(api: &Api) {
    assert_eq!(
        api.call("GET", "/api/agent", None, &[]).await.0,
        StatusCode::UNAUTHORIZED
    );
    let (status, _, _) = api
        .call("POST", "/api/auth/login", Some(json!({ "key": "wrong" })), &[])
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Wrong keys are limited (10 a window; 20 tries allow for the window turning over),
    // but they never lock out the right key: the sign-in below must still succeed.
    let mut limited = false;
    for _ in 0..20 {
        let (status, _, _) = api
            .call("POST", "/api/auth/login", Some(json!({ "key": "wrong" })), &[])
            .await;
        if status == StatusCode::TOO_MANY_REQUESTS {
            limited = true;
            break;
        }
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }
    assert!(limited, "wrong keys past the limit are refused with 429");

    let (status, session, headers) = api
        .call("POST", "/api/auth/login", Some(json!({ "key": KEY })), &[])
        .await;
    assert_eq!(
        status,
        StatusCode::OK,
        "the right key signs in while wrong keys are limited"
    );
    let (status, _, _) = api
        .call("POST", "/api/auth/login", Some(json!({ "key": "wrong" })), &[])
        .await;
    assert_eq!(
        status,
        StatusCode::TOO_MANY_REQUESTS,
        "signing in leaves the failure count alone"
    );
    let cookie = session_cookie(&headers);
    let csrf = session["csrf_token"].as_str().unwrap().to_owned();

    let (status, me, _) = api.call("GET", "/api/auth/me", None, &[("cookie", &cookie)]).await;
    assert_eq!((status, me["via"].as_str()), (StatusCode::OK, Some("dashboard")));

    let question = Some(json!({ "question": "Hello?" }));
    let (status, _, _) = api
        .call("POST", "/api/agent/runs", question.clone(), &[("cookie", &cookie)])
        .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "writes need the CSRF token");
    let (status, _, _) = api
        .call(
            "POST",
            "/api/agent/runs",
            question,
            &[("cookie", &cookie), ("x-csrf-token", &csrf)],
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);

    let (status, _, _) = api
        .call(
            "POST",
            "/api/agent/runs",
            Some(json!({ "question": " " })),
            &api.bearer(),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}

async fn tools_run_without_approval(api: &Api) {
    let run = api.finished(&api.ask("What's our usage so far?").await).await;
    assert_eq!(run["status"], "completed");
    assert!(run["answer"].as_str().unwrap().starts_with("Done."));
    assert_eq!(
        steps(&run),
        [
            "model turn 1",
            "tool 1.1 current_time",
            "tool 1.2 usage_summary",
            "model turn 2"
        ]
    );
    assert_eq!(run["usage"]["calls"], 2);
}

async fn a_note_is_saved_once_a_person_approves_it(api: &Api, state: &AppState, model: &Model) {
    let id = api.ask("Save a note about the launch").await;
    let run = api.finished(&id).await;
    assert_eq!(run["status"], "waiting");
    assert_eq!(run["awaiting"], "Save a note: “Remember the launch”");
    assert_eq!(notes(state).await, 0);

    let asked = model.calls.load(Ordering::SeqCst);
    let path = format!("/api/agent/runs/{id}/approval");
    let (status, _, _) = api
        .call("POST", &path, Some(json!({ "decision": "approved" })), &api.bearer())
        .await;
    assert_eq!(status, StatusCode::OK);

    let run = api.finished(&id).await;
    assert_eq!(run["status"], "completed");
    assert_eq!(
        steps(&run),
        ["model turn 1", "approval 1.1", "tool 1.1 save_note", "model turn 2"]
    );
    assert_eq!(
        model.calls.load(Ordering::SeqCst) - asked,
        1,
        "the recorded first turn isn't asked again"
    );
    assert_eq!(notes(state).await, 1);

    let (status, _, _) = api
        .call("POST", &path, Some(json!({ "decision": "approved" })), &api.bearer())
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
}

async fn a_rejected_note_is_never_saved(api: &Api, state: &AppState) {
    let id = api.ask("Save a note about the launch").await;
    assert_eq!(api.finished(&id).await["status"], "waiting");

    let path = format!("/api/agent/runs/{id}/approval");
    api.call("POST", &path, Some(json!({ "decision": "rejected" })), &api.bearer())
        .await;

    let run = api.finished(&id).await;
    assert_eq!(run["status"], "completed");
    assert_eq!(steps(&run), ["model turn 1", "approval 1.1", "model turn 2"]);
    assert!(run["answer"].as_str().unwrap().contains("rejected"));
    assert_eq!(notes(state).await, 1);
}

async fn a_run_whose_worker_stopped_is_picked_up_again(api: &Api, state: &AppState) {
    let id = db::new_id();
    let past = Utc::now() - TimeDelta::minutes(5);
    sqlx::query(
        "INSERT INTO trans_agent_runs (id, question, status, lease_token, leased_until, created_at, updated_at) \
         VALUES (?, 'Hello?', 'running', 'gone', ?, ?, ?)",
    )
    .bind(&id)
    .bind(past)
    .bind(past)
    .bind(past)
    .execute(&state.pool)
    .await
    .unwrap();

    assert_eq!(api.finished(&id).await["status"], "completed");
}

async fn usage_counts_every_model_call(api: &Api) {
    let (status, summary, _) = api.call("GET", "/api/usage/summary", None, &api.bearer()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(summary["calls"].as_i64().unwrap() >= 8, "{summary}");
    assert_eq!(summary["errors"], 0);
    assert!(
        summary["cost_usd"].as_f64().unwrap() > 0.0,
        "rates are set, so calls are priced"
    );
    let days = summary["days"].as_array().unwrap();
    assert_eq!(days.len(), 30, "every day of the default range, empty ones too");
    assert_eq!(days[29]["calls"], summary["calls"], "today's calls are the last day");
    assert_eq!(summary["by_model"][0]["model"], "mock-model");
    assert_eq!(summary["by_model"][0]["calls"], summary["calls"]);

    let (_, week, _) = api.call("GET", "/api/usage/summary?days=7", None, &api.bearer()).await;
    assert_eq!(week["days"].as_array().unwrap().len(), 7);

    let (_, calls, _) = api.call("GET", "/api/usage/calls?limit=2", None, &api.bearer()).await;
    assert_eq!(calls.as_array().unwrap().len(), 2);
    assert_eq!(calls[0]["model"], "mock-model");
    let (_, failed, _) = api
        .call("GET", "/api/usage/calls?status=error", None, &api.bearer())
        .await;
    assert_eq!(failed, json!([]), "every call succeeded");
}

async fn health_reports_the_workers(api: &Api, state: &AppState) {
    // Anyone may probe it, but only a signed-in caller learns the environment and the queue;
    // credentials that aren't valid count as none, so the probe still answers.
    let anonymous = json!({ "status": "ok" });
    let (status, health, _) = api.call("GET", "/api/health", None, &[]).await;
    assert_eq!((status, health), (StatusCode::OK, anonymous.clone()));
    let wrong_key = [("authorization", "Bearer not-the-key")];
    let unknown_session = format!("{SESSION_COOKIE}=not-a-session");
    let unknown_session = [("cookie", unknown_session.as_str())];
    for headers in [&wrong_key[..], &unknown_session[..]] {
        let (status, health, _) = api.call("GET", "/api/health", None, headers).await;
        assert_eq!((status, health), (StatusCode::OK, anonymous.clone()));
    }

    let full = json!({
        "status": "ok",
        "ok": true,
        "environment": "development",
        "worker": { "online": true, "workers": 2, "queued": 0, "running": 0 },
    });
    let (status, health, _) = api.call("GET", "/api/health", None, &api.bearer()).await;
    assert_eq!(
        (status, health),
        (StatusCode::OK, full.clone()),
        "every run has finished"
    );

    let (_, _, headers) = api
        .call("POST", "/api/auth/login", Some(json!({ "key": KEY })), &[])
        .await;
    let cookie = session_cookie(&headers);
    let (status, health, _) = api.call("GET", "/api/health", None, &[("cookie", &cookie)]).await;
    assert_eq!(
        (status, health),
        (StatusCode::OK, full),
        "the dashboard's session sees it all"
    );

    sqlx::query("UPDATE sys_sessions SET expires_at = ?")
        .bind(Utc::now() - TimeDelta::minutes(1))
        .execute(&state.pool)
        .await
        .unwrap();
    let (status, health, _) = api.call("GET", "/api/health", None, &[("cookie", &cookie)]).await;
    assert_eq!(
        (status, health),
        (StatusCode::OK, anonymous),
        "an expired session sees no more"
    );
}

async fn settings_are_shared_by_the_workspace(api: &Api) {
    let (status, settings, _) = api.call("GET", "/api/settings", None, &api.bearer()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        settings,
        json!({ "nav_position": "top" }),
        "the default, before anyone saves"
    );

    let side = Some(json!({ "nav_position": "side" }));
    let (status, saved, _) = api.call("PUT", "/api/settings", side, &api.bearer()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(saved["nav_position"], "side");
    let (_, settings, _) = api.call("GET", "/api/settings", None, &api.bearer()).await;
    assert_eq!(settings["nav_position"], "side");

    let wrong = Some(json!({ "nav_position": "bottom" }));
    let (status, _, _) = api.call("PUT", "/api/settings", wrong, &api.bearer()).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _, _) = api
        .call("PUT", "/api/settings", Some(json!({ "nav_position": "top" })), &[])
        .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "settings need a signed-in actor");
}

/// The `name=value` pair of the session cookie a sign-in sets.
fn session_cookie(headers: &HeaderMap) -> String {
    let set_cookie = headers[header::SET_COOKIE].to_str().unwrap();
    set_cookie.split(';').next().unwrap().to_owned()
}

fn steps(run: &Value) -> Vec<&str> {
    run["steps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|step| step["name"].as_str().unwrap())
        .collect()
}

async fn notes(state: &AppState) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM trans_notes")
        .fetch_one(&state.pool)
        .await
        .unwrap()
}

struct Api {
    app: Router,
}

impl Api {
    fn bearer(&self) -> [(&'static str, &'static str); 1] {
        [("authorization", BEARER)]
    }

    async fn call(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
        headers: &[(&str, &str)],
    ) -> (StatusCode, Value, HeaderMap) {
        let mut request = Request::builder()
            .method(method)
            .uri(path)
            .header(header::ORIGIN, "http://127.0.0.1:5710");
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let request = match body {
            Some(body) => request
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string())),
            None => request.body(Body::empty()),
        };
        let response = self.app.clone().oneshot(request.unwrap()).await.unwrap();
        let (parts, body) = response.into_parts();
        let bytes = body.collect().await.unwrap().to_bytes();
        let json = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (parts.status, json, parts.headers)
    }

    async fn ask(&self, question: &str) -> String {
        let (status, created, _) = self
            .call(
                "POST",
                "/api/agent/runs",
                Some(json!({ "question": question })),
                &self.bearer(),
            )
            .await;
        assert_eq!(status, StatusCode::CREATED);
        created["id"].as_str().unwrap().to_owned()
    }

    /// The run once it has stopped moving: completed, failed, or waiting for a person.
    async fn finished(&self, id: &str) -> Value {
        for _ in 0..200 {
            let (_, run, _) = self
                .call("GET", &format!("/api/agent/runs/{id}"), None, &self.bearer())
                .await;
            if matches!(run["status"].as_str(), Some("completed" | "failed" | "waiting")) {
                return run;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("run {id} didn't finish");
    }
}

/// An OpenAI-compatible Chat Completions endpoint with scripted answers.
struct Model {
    url: String,
    calls: Arc<AtomicUsize>,
}

impl Model {
    async fn start() -> Self {
        let calls = Arc::new(AtomicUsize::new(0));
        let app = Router::new()
            .route("/v1/chat/completions", post(complete))
            .with_state(calls.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/v1", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Self { url, calls }
    }
}

async fn complete(State(calls): State<Arc<AtomicUsize>>, Json(request): Json<Value>) -> Json<Value> {
    calls.fetch_add(1, Ordering::SeqCst);
    let messages = request["messages"].as_array().cloned().unwrap_or_default();
    let results: Vec<String> = messages
        .iter()
        .filter(|message| message["role"] == "tool")
        .map(|message| message["content"].as_str().unwrap_or_default().to_owned())
        .collect();
    let question = messages
        .iter()
        .find(|message| message["role"] == "user")
        .map(|m| m["content"].to_string());
    let question = question.unwrap_or_default().to_lowercase();

    let message = if !results.is_empty() {
        json!({ "role": "assistant", "content": format!("Done. The tools said: {}", results.join("; ")) })
    } else if question.contains("note") {
        tool_calls(&[("save_note", json!({ "text": "Remember the launch" }))])
    } else if question.contains("usage") {
        tool_calls(&[("current_time", json!({})), ("usage_summary", json!({}))])
    } else {
        json!({ "role": "assistant", "content": "Hello from the mock model." })
    };
    let finish = if message.get("tool_calls").is_some() {
        "tool_calls"
    } else {
        "stop"
    };
    Json(json!({
        "id": "chatcmpl-mock",
        "object": "chat.completion",
        "model": request["model"],
        "choices": [{ "index": 0, "message": message, "finish_reason": finish }],
        "usage": { "prompt_tokens": 42, "completion_tokens": 7, "total_tokens": 49 }
    }))
}

fn tool_calls(calls: &[(&str, Value)]) -> Value {
    let calls: Vec<Value> = calls
        .iter()
        .enumerate()
        .map(|(index, (name, arguments))| {
            json!({ "id": format!("call_{index}"), "type": "function",
                    "function": { "name": name, "arguments": arguments.to_string() } })
        })
        .collect();
    json!({ "role": "assistant", "content": null, "tool_calls": calls })
}
