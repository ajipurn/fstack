//! One access key opens everything. The dashboard trades it for an HttpOnly session
//! cookie (writes also need the session's CSRF token); scripts send it as a bearer token.

use axum::extract::{Request, State};
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::{DateTime, TimeDelta, Utc};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::Connection;
use sqlx::mysql::MySql;
use sqlx::pool::PoolConnection;
use subtle::ConstantTimeEq;

use crate::AppState;
use crate::config::Environment;
use crate::error::{ApiError, ApiResult};

/// Per project: browsers share cookies across the ports of one host.
pub const SESSION_COOKIE: &str = concat!(env!("CARGO_PKG_NAME"), "-session");
const SESSION_DAYS: i64 = 7;
const WINDOW_SECONDS: i64 = 15 * 60;
const MAX_FAILURES: u32 = 10;

#[derive(Debug, Clone, Serialize)]
pub struct Actor {
    pub via: &'static str,
    pub csrf_token: String,
}

#[derive(Deserialize)]
pub struct Login {
    key: String,
}

pub async fn login(State(state): State<AppState>, headers: HeaderMap, Json(body): Json<Login>) -> ApiResult<Response> {
    let origin = headers.get(header::ORIGIN).and_then(|value| value.to_str().ok());
    let cross_site = headers.get("sec-fetch-site").is_some_and(|value| value == "cross-site");
    if cross_site || origin.is_some_and(|origin| !state.config.allowed_origins.iter().any(|allowed| allowed == origin))
    {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "Sign in from the dashboard origin.",
        ));
    }

    let now = Utc::now();
    let token = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>());
    let key = &state.config.access_key;

    // The key is checked before the limit, and the right key never touches the counter:
    // failures from anyone (who may share the user's address) must not lock the user out.
    // Guessing is held off by the key itself (`fstack new` writes 256 random bits;
    // config.rs requires 32+ bytes), and the bearer path never limited it anyway.
    if !equal(&body.key, key) {
        let window = window_start(now);
        // The counter lives in MySQL, so the limit holds across API processes.
        let mut conn = read_committed(&state).await?;
        let mut tx = conn.begin().await?;
        sqlx::query("DELETE FROM sys_login_attempts WHERE window_start < ?")
            .bind(window)
            .execute(&mut *tx)
            .await?;
        sqlx::query("INSERT INTO sys_login_attempts (window_start, failures) VALUES (?, 0) ON DUPLICATE KEY UPDATE failures = failures")
            .bind(window)
            .execute(&mut *tx)
            .await?;
        let failures: u32 =
            sqlx::query_scalar("SELECT failures FROM sys_login_attempts WHERE window_start = ? FOR UPDATE")
                .bind(window)
                .fetch_one(&mut *tx)
                .await?;
        if failures >= MAX_FAILURES {
            tx.commit().await?;
            return Err(ApiError::new(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many attempts. Try again later.",
            ));
        }
        sqlx::query("UPDATE sys_login_attempts SET failures = failures + 1 WHERE window_start = ?")
            .bind(window)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "That access key is not valid."));
    }

    let mut conn = read_committed(&state).await?;
    let mut tx = conn.begin().await?;
    sqlx::query("DELETE FROM sys_sessions WHERE expires_at < ?")
        .bind(now)
        .execute(&mut *tx)
        .await?;
    if let Some(previous) = cookie(&headers, SESSION_COOKIE) {
        sqlx::query("DELETE FROM sys_sessions WHERE id = ?")
            .bind(mac(key, "session", previous))
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("INSERT INTO sys_sessions (id, expires_at) VALUES (?, ?)")
        .bind(mac(key, "session", &token))
        .bind(now + TimeDelta::days(SESSION_DAYS))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    let secure = if state.config.environment == Environment::Production {
        "; Secure"
    } else {
        ""
    };
    let max_age = SESSION_DAYS * 24 * 60 * 60;
    let set_cookie =
        format!("{SESSION_COOKIE}={token}; Path=/api; HttpOnly; SameSite=Strict; Max-Age={max_age}{secure}");
    let actor = Actor {
        via: "dashboard",
        csrf_token: mac(key, "csrf", &token),
    };
    Ok(([(header::SET_COOKIE, set_cookie)], Json(actor)).into_response())
}

/// A connection whose next transaction runs at READ COMMITTED, as the TypeScript template's
/// sign-in does. At MySQL's default REPEATABLE READ the range DELETEs in `login` take gap
/// locks, and sign-ins at the same moment deadlock (error 1213) instead of waiting their turn.
async fn read_committed(state: &AppState) -> sqlx::Result<PoolConnection<MySql>> {
    let mut conn = state.pool.acquire().await?;
    sqlx::raw_sql("SET TRANSACTION ISOLATION LEVEL READ COMMITTED")
        .execute(&mut *conn)
        .await?;
    Ok(conn)
}

pub async fn me(Extension(actor): Extension<Actor>) -> Json<Actor> {
    Json(actor)
}

pub async fn logout(State(state): State<AppState>, headers: HeaderMap) -> ApiResult<Response> {
    if let Some(token) = cookie(&headers, SESSION_COOKIE) {
        sqlx::query("DELETE FROM sys_sessions WHERE id = ?")
            .bind(mac(&state.config.access_key, "session", token))
            .execute(&state.pool)
            .await?;
    }
    let cleared = format!("{SESSION_COOKIE}=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0");
    Ok(([(header::SET_COOKIE, cleared)], StatusCode::NO_CONTENT).into_response())
}

/// Middleware for every route that needs a signed-in dashboard or the access key.
pub async fn require_actor(State(state): State<AppState>, mut request: Request, next: Next) -> ApiResult<Response> {
    let actor = authenticate(&state, request.headers(), request.method()).await?;
    request.extensions_mut().insert(actor);
    Ok(next.run(request).await)
}

/// The actor behind a request, or `None` when it carries no credentials or ones that aren't
/// valid (a wrong key, an expired session, a write without its CSRF token): for routes anyone
/// may call that tell a signed-in caller more. A database error still fails the request.
pub async fn optional_actor(state: &AppState, headers: &HeaderMap, method: &Method) -> ApiResult<Option<Actor>> {
    match authenticate(state, headers, method).await {
        Ok(actor) => Ok(Some(actor)),
        Err(error) if error.status == StatusCode::SERVICE_UNAVAILABLE => Err(error),
        Err(_) => Ok(None),
    }
}

async fn authenticate(state: &AppState, headers: &HeaderMap, method: &Method) -> ApiResult<Actor> {
    let key = &state.config.access_key;

    if let Some(authorization) = headers.get(header::AUTHORIZATION) {
        let bearer = authorization
            .to_str()
            .ok()
            .and_then(|value| value.split_once(' '))
            .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
            .map(|(_, token)| token.trim());
        return match bearer {
            Some(token) if equal(token, key) => Ok(Actor {
                via: "api",
                csrf_token: String::new(),
            }),
            _ => Err(ApiError::new(StatusCode::UNAUTHORIZED, "Invalid access key.")),
        };
    }

    let signed_out = || ApiError::new(StatusCode::UNAUTHORIZED, "Please sign in.");
    let token = cookie(headers, SESSION_COOKIE).ok_or_else(signed_out)?;
    let session: Option<i64> = sqlx::query_scalar("SELECT 1 FROM sys_sessions WHERE id = ? AND expires_at > ?")
        .bind(mac(key, "session", token))
        .bind(Utc::now())
        .fetch_optional(&state.pool)
        .await?;
    session.ok_or_else(signed_out)?;

    let csrf = mac(key, "csrf", token);
    let safe = matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS);
    let sent = headers
        .get("x-csrf-token")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    if !safe && !equal(sent, &csrf) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "Your session expired. Reload the page.",
        ));
    }
    Ok(Actor {
        via: "dashboard",
        csrf_token: csrf,
    })
}

fn cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(key, value)| *key == name && !value.is_empty())
        .map(|(_, value)| value)
}

fn window_start(now: DateTime<Utc>) -> DateTime<Utc> {
    let seconds = now.timestamp();
    DateTime::from_timestamp(seconds - seconds.rem_euclid(WINDOW_SECONDS), 0).unwrap_or(now)
}

/// Sessions and CSRF tokens are stored and compared as MACs under the access key, so
/// rotating the key signs everyone out.
fn mac(key: &str, namespace: &str, token: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key.as_bytes()).expect("HMAC takes keys of any length");
    mac.update(namespace.as_bytes());
    mac.update(b":");
    mac.update(token.as_bytes());
    mac.finalize()
        .into_bytes()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn equal(got: &str, wanted: &str) -> bool {
    Sha256::digest(got.as_bytes())
        .ct_eq(&Sha256::digest(wanted.as_bytes()))
        .into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cookies_are_found_among_others() {
        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            format!("theme=dark; {SESSION_COOKIE}=abc; other=1").parse().unwrap(),
        );
        assert_eq!(cookie(&headers, SESSION_COOKIE), Some("abc"));
        assert_eq!(cookie(&headers, "missing"), None);
    }

    #[test]
    fn macs_depend_on_the_namespace_and_key() {
        assert_ne!(mac("key", "session", "t"), mac("key", "csrf", "t"));
        assert_ne!(mac("key", "session", "t"), mac("other", "session", "t"));
        assert_eq!(mac("key", "csrf", "t").len(), 64);
    }

    #[test]
    fn login_windows_are_fifteen_minutes() {
        let at = DateTime::parse_from_rfc3339("2026-01-01T10:29:59Z")
            .unwrap()
            .with_timezone(&Utc);
        assert_eq!(window_start(at).to_rfc3339(), "2026-01-01T10:15:00+00:00");
    }
}
