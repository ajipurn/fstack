"""Access keys: the owner's key (APP_ACCESS_KEY) may do everything; a role's key (issued in
Configure → Roles, services/roles.py) may do what its role allows. Either opens the
dashboard and the API.

- Browser: POST /api/auth/login with a key → a random session token in an HttpOnly
  cookie (stored hashed) + a per-session CSRF token. The key never lives in the browser.
- API clients: `Authorization: Bearer <key>` on every request; no cookie, no CSRF.

Each session remembers which key opened it, so changing APP_ACCESS_KEY signs the owner's
browsers out, and a role's new key (or none) signs out that role's. A role's permissions are
read on every request, so an edit applies to its next one. Failed logins are throttled per ip.
"""

import secrets
import time
from dataclasses import dataclass
from typing import Any, Literal

from app.core.config import get_settings
from app.core.permissions import ALL, parse
from app.core.security import digest, new_token
from app.core.utils import loads, stamp, uid
from app.db.session import Connection

MAX_PER_IP = 20  # failed logins per ip per window
WINDOW_SECONDS = 15 * 60

DASHBOARD = {"id": "dashboard"}  # actor for browser sessions
API = {"id": "api"}  # actor for bearer-key requests
# Who a key is: its role ({"id", "name"}, None for the owner) and what it may do.
OWNER: dict[str, Any] = {"role": None, "permissions": ALL}


@dataclass(frozen=True)
class Session:
    token: str
    csrf_token: str
    max_age: int
    access: dict[str, Any]


def _key() -> str:
    return get_settings().access_key.strip()


def key_id(key: str) -> str:
    """Short fingerprint of the owner's key that opened a session (never the key itself)."""
    return digest(f"session:{key}")[:16]


def role_key_id(key_hash: str) -> str:
    """A role session's fingerprint of the key that opened it: its stored hash's start, so a
    session opened just before the key changed never outlives it."""
    return key_hash[:16]


def key_matches(candidate: str) -> bool:
    key = _key()
    return bool(key) and secrets.compare_digest(digest(candidate), digest(key))


def _role_access(row: Any) -> dict[str, Any]:
    return {
        "role": {"id": row["id"], "name": row["name"]},
        "permissions": parse(loads(row["permissions"], [])),
    }


def _role_by_key(db: Connection, key: str) -> Any:
    return db.execute(
        "SELECT id, name, permissions, key_hash FROM sys_roles WHERE key_hash=?", (digest(key),)
    ).fetchone()


def bearer(db: Connection, key: str) -> dict[str, Any] | None:
    """Who an `Authorization: Bearer` key is: the owner, a role, or nobody (None)."""
    if key_matches(key):
        return OWNER
    row = _role_by_key(db, key)
    return _role_access(row) if row else None


def login(db: Connection, key: str, ip: str = "") -> Session | Literal["locked", "invalid"]:
    """Returns a status instead of raising so attempt rows still commit."""
    now = time.time()
    since = now - WINDOW_SECONDS
    db.execute("DELETE FROM sys_login_attempts WHERE attempted_at < ?", (since,))
    failures = db.execute(
        "SELECT COUNT(*) FROM sys_login_attempts WHERE ip=? AND attempted_at >= ?", (ip, since)
    ).scalar()
    if failures >= MAX_PER_IP:
        return "locked"
    owner_key = key_matches(key)
    role = None if owner_key else _role_by_key(db, key)
    if not owner_key and role is None:
        db.execute(
            "INSERT INTO sys_login_attempts (id, ip, attempted_at) VALUES (?,?,?)",
            (uid(), ip, now),
        )
        return "invalid"
    owner = key_id(_key())
    db.execute("DELETE FROM sys_login_attempts WHERE ip=?", (ip,))
    # Expired sessions go, and the owner's opened with a key that has since changed.
    db.execute(
        "DELETE FROM sys_sessions WHERE expires_at < ? OR (role_id IS NULL AND key_id <> ?)",
        (now, owner),
    )
    max_age = get_settings().session_hours * 3600
    token, csrf = new_token(), new_token()
    db.execute(
        "INSERT INTO sys_sessions (token_hash, key_id, csrf_token, expires_at, created_at,"
        " role_id) VALUES (?,?,?,?,?,?)",
        (
            digest(token),
            role_key_id(role["key_hash"]) if role else owner,
            csrf,
            now + max_age,
            stamp(),
            role["id"] if role else None,
        ),
    )
    return Session(token, csrf, max_age, _role_access(role) if role else OWNER)


def logout(db: Connection, token: str) -> None:
    if token:
        db.execute("DELETE FROM sys_sessions WHERE token_hash=?", (digest(token),))


def session_for(db: Connection, token: str) -> dict[str, Any] | None:
    """The live session for a cookie token, opened with a key that still holds: the owner's
    current one, or its role's current one. Its csrf_token, role and permissions."""
    if not token:
        return None
    row = db.execute(
        "SELECT s.csrf_token, s.key_id, s.role_id, r.id, r.name, r.permissions, r.key_hash"
        " FROM sys_sessions s LEFT JOIN sys_roles r ON r.id = s.role_id"
        " WHERE s.token_hash=? AND s.expires_at > ?",
        (digest(token), time.time()),
    ).fetchone()
    if not row:
        return None
    if row["role_id"] is None:
        key = _key()
        live = bool(key) and row["key_id"] == key_id(key)
        return {"csrf_token": row["csrf_token"], **OWNER} if live else None
    if not row["key_hash"] or row["key_id"] != role_key_id(row["key_hash"]):
        return None  # its role, or its role's key, is gone
    return {"csrf_token": row["csrf_token"], **_role_access(row)}
