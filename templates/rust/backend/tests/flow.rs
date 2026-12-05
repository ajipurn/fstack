//! The API and the agent workers against a real MySQL, a scripted model and a scripted
//! models.dev. Runs when TEST_DATABASE_URL points at a MySQL server whose user may create
//! databases; each run uses (and drops) a database of its own.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use app::auth::SESSION_COOKIE;
use app::config::Config;
use app::{AppState, db, router, seed, worker};
use axum::body::Body;
use axum::extract::State;
use axum::http::{HeaderMap, Request, StatusCode, header};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{TimeDelta, Utc};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use sqlx::MySql;
use sqlx::migrate::MigrateDatabase;
use tower::ServiceExt;

const KEY: &str = "test-access-key-that-is-long-enough-1234";
const BEARER: &str = "Bearer test-access-key-that-is-long-enough-1234";
/// The key of the provider added in the dashboard: the scripted model refuses mock-large
/// without it, so a run that gets an answer proves it was decrypted and sent.
const PROVIDER_KEY: &str = "sk-mock-provider-secret-9876";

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
    // A project from before Configure → Providers: its model is APP_LLM_* in backend/.env.
    let config = Config::from_vars(|name| {
        let value = match name {
            "APP_ACCESS_KEY" => KEY.to_owned(),
            "APP_DATABASE_URL" => url.clone(),
            "APP_ENCRYPTION_KEY" => "ab".repeat(32),
            "APP_MODELS_DEV_URL" => format!("{}/models.dev.json", model.root),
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
    migrate_seeds_the_agent_from_the_old_settings(&state).await;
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
    providers_are_added_tested_and_chosen_in_the_dashboard(&api, &state, &model).await;
    prompts_are_versioned_and_runs_use_the_active_one(&api, &state).await;
    prices_sync_from_models_dev_and_keep_manual_ones(&api).await;
    a_run_can_name_another_provider_and_model(&api).await;
    a_model_that_takes_tools_only_on_responses_still_runs(&api, &state, &model).await;
    removing_the_agents_provider_says_what_to_do(&api).await;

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

async fn migrate_seeds_the_agent_from_the_old_settings(state: &AppState) {
    let prompts = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("prompts");
    let run = || seed::run(&state.pool, &state.config, &state.cipher, state.llm.http(), &prompts);
    let report = run().await.unwrap();
    assert_eq!(report[0], "prompt agent: created v1", "{report:?}");
    assert!(report[1].starts_with("provider: created \"127.0.0.1:"), "{report:?}");
    assert_eq!(
        report[2], "prices: 2 models in 2 catalogs from models.dev",
        "the manual price from APP_LLM_*_RATE stays"
    );

    let report = run().await.unwrap();
    assert_eq!(
        report,
        [
            "prompts: up to date",
            "provider: providers exist, so APP_LLM_* in backend/.env is unused: remove it"
        ],
        "a second migrate changes nothing"
    );
    let (catalogs, manual): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(DISTINCT catalog_id), CAST(SUM(source = 'manual') AS SIGNED) FROM master_model_prices",
    )
    .fetch_one(&state.pool)
    .await
    .unwrap();
    assert_eq!(
        (catalogs, manual),
        (2, 1),
        "models.dev's catalogs in use, and APP_LLM_*_RATE as a manual price"
    );
}

async fn providers_are_added_tested_and_chosen_in_the_dashboard(api: &Api, state: &AppState, model: &Model) {
    let (status, providers, _) = api.call("GET", "/api/providers", None, &api.bearer()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(providers.as_array().unwrap().len(), 1, "the one APP_LLM_* made");
    assert_eq!(providers[0]["models"], json!(["mock-model"]));

    let body =
        json!({ "name": "Mock", "kind": "openai", "base_url": format!("{}/", model.url), "api_key": PROVIDER_KEY });
    let (status, created, _) = api
        .call("POST", "/api/providers", Some(body.clone()), &api.bearer())
        .await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    assert_eq!(created["base_url"], model.url, "the trailing slash goes");
    assert_eq!(
        (&created["secret_configured"], &created["secret_hint"]),
        (&json!(true), &json!("sk-••••9876"))
    );
    assert!(created.get("api_key").is_none() && created.get("encrypted_secret").is_none());
    let id = created["id"].as_str().unwrap().to_owned();
    let stored: String = sqlx::query_scalar("SELECT encrypted_secret FROM master_providers WHERE id = ?")
        .bind(&id)
        .fetch_one(&state.pool)
        .await
        .unwrap();
    assert!(!stored.contains(PROVIDER_KEY), "the key is encrypted at rest");

    let (status, _, _) = api.call("POST", "/api/providers", Some(body), &api.bearer()).await;
    assert_eq!(status, StatusCode::CONFLICT, "names are unique");

    // A connection test with the stored key loads the model list, and the provider keeps it.
    let probe = json!({ "name": "Mock", "kind": "openai", "base_url": model.url, "provider_id": id });
    let (status, tested, _) = api
        .call("POST", "/api/providers/probe", Some(probe), &api.bearer())
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(tested["ok"], true, "{tested}");
    assert_eq!(
        tested["models"],
        json!(["mock-large", "mock-model"]),
        "embedding models are left out"
    );
    let wrong = json!({ "name": "Mock", "kind": "openai", "base_url": model.url, "api_key": "sk-wrong-key-000" });
    let (_, failed, _) = api
        .call("POST", "/api/providers/probe", Some(wrong), &api.bearer())
        .await;
    assert_eq!(failed["ok"], false);
    assert!(!failed["message"].as_str().unwrap().contains("sk-wrong"), "{failed}");

    let (_, providers, _) = api.call("GET", "/api/providers", None, &api.bearer()).await;
    let mock = providers
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == id.as_str())
        .unwrap()
        .clone();
    assert_eq!(
        (&mock["last_test_ok"], &mock["models"]),
        (&json!(true), &tested["models"])
    );
    assert_eq!(mock["revision"], 1, "a test is no edit");

    // Edits name the revision they loaded, and a stored key never follows a new URL.
    let path = format!("/api/providers/{id}");
    let edit = |revision: i64, base_url: &str| json!({ "name": "Mock", "kind": "openai", "base_url": base_url, "models": mock["models"], "revision": revision });
    let (status, _, _) = api.call("PUT", &path, Some(edit(7, &model.url)), &api.bearer()).await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, _, _) = api
        .call("PUT", &path, Some(edit(1, "https://elsewhere.test/v1")), &api.bearer())
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, saved, _) = api.call("PUT", &path, Some(edit(1, &model.url)), &api.bearer()).await;
    assert_eq!((status, &saved["revision"]), (StatusCode::OK, &json!(2)));
    assert_eq!(saved["secret_hint"], "sk-••••9876", "a blank key keeps the stored one");

    let choice = json!({ "provider_id": id, "model": "mock-large" });
    let (status, agent, _) = api.call("PUT", "/api/agent", Some(choice), &api.bearer()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        (&agent["provider"], &agent["model"], &agent["problem"]),
        (&json!("Mock"), &json!("mock-large"), &Value::Null)
    );
    assert_eq!(agent["prompt"]["version"], 1);

    let run = api.finished(&api.ask("Hello?").await).await;
    assert_eq!(run["status"], "completed", "{run}");
    assert_eq!(
        (&run["provider"], &run["model"]),
        (&json!("Mock"), &json!("mock-large"))
    );
    let (_, calls, _) = api.call("GET", "/api/usage/calls?limit=1", None, &api.bearer()).await;
    assert_eq!(
        (&calls[0]["provider"], &calls[0]["model"]),
        (&json!("Mock"), &json!("mock-large"))
    );
    assert!(
        (calls[0]["cost_usd"].as_f64().unwrap() - (42.0 * 3.0 + 7.0 * 15.0) / 1e6).abs() < 1e-12,
        "priced from models.dev: {calls}"
    );
}

async fn prompts_are_versioned_and_runs_use_the_active_one(api: &Api, state: &AppState) {
    let (status, prompts, _) = api.call("GET", "/api/prompts", None, &api.bearer()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(prompts.as_array().unwrap().len(), 1);
    assert_eq!(
        (
            &prompts[0]["key"],
            &prompts[0]["active_version"],
            &prompts[0]["has_draft"]
        ),
        (&json!("agent"), &json!(1), &json!(false))
    );

    let (status, prompt, _) = api
        .call("POST", "/api/prompts/agent/draft", Some(json!({})), &api.bearer())
        .await;
    assert_eq!(status, StatusCode::CREATED);
    let draft = prompt["versions"][0].clone();
    assert_eq!((&draft["version"], &draft["status"]), (&json!(2), &json!("draft")));
    let (status, _, _) = api
        .call("POST", "/api/prompts/agent/draft", Some(json!({})), &api.bearer())
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "one draft at a time");

    let system = "Answer like a pirate.";
    let save = |revision: &Value| json!({ "system": system, "user_template": "{{question}}", "note": "Pirate", "revision": revision });
    let (status, saved, _) = api
        .call(
            "PUT",
            "/api/prompts/agent/draft",
            Some(save(&draft["revision"])),
            &api.bearer(),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _, _) = api
        .call(
            "PUT",
            "/api/prompts/agent/draft",
            Some(save(&draft["revision"])),
            &api.bearer(),
        )
        .await;
    assert_eq!(status, StatusCode::CONFLICT, "a stale autosave doesn't overwrite");
    let bad = json!({ "system": "{{Name}}", "user_template": "x", "revision": saved["revision"] });
    let (status, _, _) = api
        .call("PUT", "/api/prompts/agent/draft", Some(bad), &api.bearer())
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    let publish = json!({ "revision": saved["revision"], "note": "", "activate": true });
    let (status, prompt, _) = api
        .call("POST", "/api/prompts/agent/draft/publish", Some(publish), &api.bearer())
        .await;
    assert_eq!(status, StatusCode::OK, "{prompt}");
    let v2 = prompt["versions"][0].clone();
    assert_eq!((&v2["status"], &v2["note"]), (&json!("published"), &json!("Pirate")));
    assert_eq!(prompt["active_version_id"], v2["id"]);
    assert_eq!(v2["digest"].as_str().unwrap().len(), 64);

    let run = api.finished(&api.ask("Hello?").await).await;
    assert!(run["answer"].as_str().unwrap().starts_with("Arr"), "{run}");
    assert_eq!(run["prompt_version"], 2);
    let version: Option<u32> =
        sqlx::query_scalar("SELECT prompt_version FROM trans_llm_calls ORDER BY created_at DESC LIMIT 1")
            .fetch_one(&state.pool)
            .await
            .unwrap();
    assert_eq!(version, Some(2), "each call records its prompt version");

    // Rolling back is activating v1 again.
    let v1 = prompt["versions"][1]["id"].clone();
    let (status, prompt, _) = api
        .call(
            "POST",
            "/api/prompts/agent/activate",
            Some(json!({ "version_id": v1 })),
            &api.bearer(),
        )
        .await;
    assert_eq!((status, &prompt["active_version"]), (StatusCode::OK, &json!(1)));
    let run = api.finished(&api.ask("Hello?").await).await;
    assert_eq!(run["answer"], "Hello from the mock model.");

    // Publishing the same text again is refused.
    let (_, prompt, _) = api
        .call(
            "POST",
            "/api/prompts/agent/draft",
            Some(json!({ "from_version_id": v2["id"] })),
            &api.bearer(),
        )
        .await;
    let again = json!({ "revision": prompt["versions"][0]["revision"], "activate": true });
    let (status, refused, _) = api
        .call("POST", "/api/prompts/agent/draft/publish", Some(again), &api.bearer())
        .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(refused["detail"], "Identical to v2. Activate that version instead.");
    let (status, _, _) = api
        .call("DELETE", "/api/prompts/agent/draft", None, &api.bearer())
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let new = json!({ "key": "summarize", "name": "Summarize", "user_template": "{{text}}" });
    let (status, created, _) = api.call("POST", "/api/prompts", Some(new.clone()), &api.bearer()).await;
    assert_eq!(
        (status, &created["versions"][0]["variables"]),
        (StatusCode::CREATED, &json!(["text"]))
    );
    let (status, _, _) = api.call("POST", "/api/prompts", Some(new), &api.bearer()).await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, _, _) = api.call("DELETE", "/api/prompts/summarize", None, &api.bearer()).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
}

async fn prices_sync_from_models_dev_and_keep_manual_ones(api: &Api) {
    let manual = json!({ "catalog_id": "openai", "model_id": "mock-large", "input": 0.5, "output": 1 });
    let (status, _, _) = api.call("PUT", "/api/models/manual", Some(manual), &api.bearer()).await;
    assert_eq!(status, StatusCode::OK);
    let (status, synced, _) = api.call("POST", "/api/models/sync", None, &api.bearer()).await;
    assert_eq!(status, StatusCode::OK, "{synced}");
    assert_eq!(synced["manual_kept"], 2);

    let (status, listing, _) = api.call("GET", "/api/models?q=MOCK-LARGE", None, &api.bearer()).await;
    assert_eq!(status, StatusCode::OK);
    let models = listing["models"].as_array().unwrap();
    assert_eq!(models.len(), 1, "{listing}");
    assert_eq!(
        (&models[0]["source"], &models[0]["input"]),
        (&json!("manual"), &json!(0.5))
    );
    assert_eq!(listing["summary"]["catalogs"], 2);
}

async fn a_run_can_name_another_provider_and_model(api: &Api) {
    let (_, providers, _) = api.call("GET", "/api/providers", None, &api.bearer()).await;
    let bootstrap = providers
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["name"] != "Mock")
        .unwrap();
    let body = json!({ "question": "Hello?", "provider": bootstrap["name"], "model": "mock-model" });
    let (status, created, _) = api.call("POST", "/api/agent/runs", Some(body), &api.bearer()).await;
    assert_eq!(status, StatusCode::CREATED);
    let run = api.finished(created["id"].as_str().unwrap()).await;
    assert_eq!(
        (&run["status"], &run["model"]),
        (&json!("completed"), &json!("mock-model"))
    );

    let body = json!({ "question": "Hello?", "provider": "Nobody" });
    let (status, refused, _) = api.call("POST", "/api/agent/runs", Some(body), &api.bearer()).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(refused["detail"], "There is no provider \"Nobody\".");
}

async fn a_model_that_takes_tools_only_on_responses_still_runs(api: &Api, state: &AppState, model: &Model) {
    // Like gpt-6-luna: on Chat Completions it refuses function tools while it reasons.
    let body = json!({ "name": "Reasoner", "kind": "openai", "protocol": "chat", "base_url": model.url,
                       "api_key": PROVIDER_KEY, "models": ["mock-reasoner"] });
    let (status, created, _) = api.call("POST", "/api/providers", Some(body), &api.bearer()).await;
    assert_eq!(status, StatusCode::CREATED, "{created}");
    assert_eq!(created["protocol"], "chat");

    let ask = |question: &str| json!({ "question": question, "provider": "Reasoner", "model": "mock-reasoner" });
    let (status, run, _) = api
        .call(
            "POST",
            "/api/agent/runs",
            Some(ask("What is our usage?")),
            &api.bearer(),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED, "{run}");
    let run = api.finished(run["id"].as_str().unwrap()).await;
    assert_eq!(run["status"], "completed", "{run}");
    assert!(
        run["answer"]
            .as_str()
            .unwrap_or_default()
            .starts_with("Done on Responses."),
        "{run}"
    );
    assert_eq!(
        steps(&run),
        [
            "model turn 1",
            "tool 1.1 current_time",
            "tool 1.2 usage_summary",
            "model turn 2"
        ]
    );
    assert_eq!(
        (REFUSED.load(Ordering::SeqCst), RESPONSES.load(Ordering::SeqCst)),
        (1, 2),
        "refused once on Chat Completions, then both turns on Responses"
    );
    assert_eq!(run["usage"]["calls"], 3, "the refused request is a call too");
    let calls: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT status, error FROM trans_llm_calls WHERE run_id = ? ORDER BY created_at, status DESC")
            .bind(run["id"].as_str().unwrap())
            .fetch_all(&state.pool)
            .await
            .unwrap();
    assert_eq!(calls.len(), 3, "{calls:?}");
    let refused = calls.iter().find(|(status, _)| status == "error").unwrap();
    assert!(
        refused.1.as_deref().unwrap().starts_with(
            "Chat Completions refused, asked again on the Responses API: Reasoner answered HTTP 400: Function tools"
        ),
        "{refused:?}"
    );

    // The next run goes straight to Responses.
    let (_, again, _) = api
        .call("POST", "/api/agent/runs", Some(ask("Hello?")), &api.bearer())
        .await;
    let again = api.finished(again["id"].as_str().unwrap()).await;
    assert_eq!(again["status"], "completed", "{again}");
    assert_eq!(
        (REFUSED.load(Ordering::SeqCst), RESPONSES.load(Ordering::SeqCst)),
        (1, 3)
    );
}

async fn removing_the_agents_provider_says_what_to_do(api: &Api) {
    let (_, agent, _) = api.call("GET", "/api/agent", None, &api.bearer()).await;
    let path = format!("/api/providers/{}", agent["provider_id"].as_str().unwrap());
    let (status, _, _) = api.call("DELETE", &path, None, &api.bearer()).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, agent, _) = api.call("GET", "/api/agent", None, &api.bearer()).await;
    assert_eq!(
        agent["problem"],
        "Pick the agent's provider and model on the Agent page."
    );
    let (status, _, _) = api
        .call(
            "POST",
            "/api/agent/runs",
            Some(json!({ "question": "Hello?" })),
            &api.bearer(),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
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

/// An OpenAI-compatible endpoint (chat completions and the model list) with scripted
/// answers, and a models.dev catalog.
struct Model {
    root: String,
    url: String,
    calls: Arc<AtomicUsize>,
}

impl Model {
    async fn start() -> Self {
        let calls = Arc::new(AtomicUsize::new(0));
        let app = Router::new()
            .route("/v1/chat/completions", post(complete))
            .route("/v1/responses", post(respond))
            .route("/v1/models", get(list_models))
            .route("/models.dev.json", get(models_dev))
            .with_state(calls.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let root = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Self {
            url: format!("{root}/v1"),
            root,
            calls,
        }
    }
}

fn authorized(headers: &HeaderMap) -> bool {
    headers.get(header::AUTHORIZATION).and_then(|value| value.to_str().ok()) == Some(&format!("Bearer {PROVIDER_KEY}"))
}

async fn list_models(headers: HeaderMap) -> (StatusCode, Json<Value>) {
    if !authorized(&headers) {
        let error = json!({ "error": { "message": "Incorrect API key provided" } });
        return (StatusCode::UNAUTHORIZED, Json(error));
    }
    let models = json!({ "object": "list", "data": [
        { "id": "mock-model" }, { "id": "mock-large" }, { "id": "text-embedding-mock" }
    ] });
    (StatusCode::OK, Json(models))
}

async fn models_dev() -> Json<Value> {
    Json(json!({
        "openai": { "models": {
            "mock-large": { "name": "Mock Large", "cost": { "input": 3, "output": 15 }, "limit": { "context": 200000 } },
            "mock-model": { "name": "Mock", "cost": { "input": 9, "output": 9 } }
        } },
        "anthropic": { "models": { "claude-mock": { "cost": { "input": 1, "output": 5 } } } },
        "somebody-else": { "models": { "other": { "cost": { "input": 1, "output": 1 } } } }
    }))
}

async fn complete(
    State(calls): State<Arc<AtomicUsize>>,
    headers: HeaderMap,
    Json(request): Json<Value>,
) -> (StatusCode, Json<Value>) {
    if request["model"] == "mock-large" && !authorized(&headers) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": { "message": "no key" } })),
        );
    }
    if request["model"] == "mock-reasoner" && request.get("tools").is_some() {
        REFUSED.fetch_add(1, Ordering::SeqCst);
        let error = json!({ "error": {
            "message": "Function tools with reasoning_effort are not supported for mock-reasoner in /v1/chat/completions. \
                        To use function tools, use /v1/responses or set reasoning_effort to 'none'.",
            "type": "invalid_request_error", "param": "reasoning_effort", "code": null } });
        return (StatusCode::BAD_REQUEST, Json(error));
    }
    calls.fetch_add(1, Ordering::SeqCst);
    let messages = request["messages"].as_array().cloned().unwrap_or_default();
    let pirate = messages
        .iter()
        .any(|message| message["role"] != "user" && message["content"].to_string().contains("pirate"));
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
    } else if pirate {
        json!({ "role": "assistant", "content": "Arr, hello from the mock model." })
    } else {
        json!({ "role": "assistant", "content": "Hello from the mock model." })
    };
    let finish = if message.get("tool_calls").is_some() {
        "tool_calls"
    } else {
        "stop"
    };
    let answer = json!({
        "id": "chatcmpl-mock",
        "object": "chat.completion",
        "model": request["model"],
        "choices": [{ "index": 0, "message": message, "finish_reason": finish }],
        "usage": { "prompt_tokens": 42, "completion_tokens": 7, "total_tokens": 49 }
    });
    (StatusCode::OK, Json(answer))
}

/// Chat Completions requests the reasoning model refused, and Responses requests answered.
static REFUSED: AtomicUsize = AtomicUsize::new(0);
static RESPONSES: AtomicUsize = AtomicUsize::new(0);

/// OpenAI's Responses API for the reasoning model, as strict as OpenAI about the items: the
/// instructions and tools come as Responses fields, a function call sent back has only its
/// `call_id` (with its `fc_` id it would need the reasoning item, which isn't kept), and every
/// output answers a call.
async fn respond(headers: HeaderMap, Json(request): Json<Value>) -> (StatusCode, Json<Value>) {
    let refuse = |message: String| {
        let error = json!({ "error": { "message": message, "type": "invalid_request_error" } });
        (StatusCode::BAD_REQUEST, Json(error))
    };
    if !authorized(&headers) {
        let error = json!({ "error": { "message": "Incorrect API key provided" } });
        return (StatusCode::UNAUTHORIZED, Json(error));
    }
    if request["model"] != "mock-reasoner" || request["store"] != false {
        return refuse(format!("unexpected request: {request}"));
    }
    if !request["instructions"].as_str().is_some_and(|text| !text.is_empty()) {
        return refuse("the system prompt should be `instructions`".into());
    }
    let tools = request["tools"].as_array().cloned().unwrap_or_default();
    if tools.len() != 3
        || tools
            .iter()
            .any(|tool| tool["type"] != "function" || tool["name"].as_str().is_none())
    {
        return refuse(format!(
            "tools should be the agent's three functions: {}",
            request["tools"]
        ));
    }
    let input = request["input"].as_array().cloned().unwrap_or_default();
    let mut called = Vec::new();
    let mut results = Vec::new();
    for item in &input {
        match item["type"].as_str() {
            Some("function_call") => {
                if let Some(id) = item.get("id") {
                    return refuse(format!(
                        "Item '{id}' of type 'function_call' was provided without its required 'reasoning' item"
                    ));
                }
                called.push(item["call_id"].as_str().unwrap_or_default().to_owned());
            }
            Some("function_call_output") => {
                let call = item["call_id"].as_str().unwrap_or_default();
                if !called.iter().any(|id| id == call) {
                    return refuse(format!(
                        "No tool call found for function call output with call_id {call}."
                    ));
                }
                results.push(item["output"].as_str().unwrap_or_default().to_owned());
            }
            _ if item["role"] == "user" || item["type"] == "message" => {}
            _ => return refuse(format!("unexpected input item: {item}")),
        }
    }
    RESPONSES.fetch_add(1, Ordering::SeqCst);
    let question = input
        .iter()
        .find(|item| item["role"] == "user")
        .map(|item| item["content"].to_string().to_lowercase())
        .unwrap_or_default();
    let reasoning = json!({ "type": "reasoning", "id": "rs_mock", "summary": [] });
    let output = if !results.is_empty() {
        let text = format!("Done on Responses. The tools said: {}", results.join("; "));
        json!([reasoning, { "type": "message", "id": "msg_mock", "role": "assistant", "status": "completed",
                            "content": [{ "type": "output_text", "text": text, "annotations": [] }] }])
    } else if question.contains("usage") {
        json!([reasoning,
            { "type": "function_call", "id": "fc_0", "call_id": "call_0", "name": "current_time", "arguments": "{}", "status": "completed" },
            { "type": "function_call", "id": "fc_1", "call_id": "call_1", "name": "usage_summary", "arguments": "{}", "status": "completed" }])
    } else {
        json!([reasoning, { "type": "message", "id": "msg_mock", "role": "assistant", "status": "completed",
                            "content": [{ "type": "output_text", "text": "Hello on Responses.", "annotations": [] }] }])
    };
    let answer = json!({
        "id": "resp_mock", "object": "response", "status": "completed", "model": "mock-reasoner", "output": output,
        "usage": { "input_tokens": 42, "output_tokens": 7, "total_tokens": 49,
                   "input_tokens_details": { "cached_tokens": 0 }, "output_tokens_details": { "reasoning_tokens": 3 } }
    });
    (StatusCode::OK, Json(answer))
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
