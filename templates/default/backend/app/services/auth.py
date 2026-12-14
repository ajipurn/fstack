"""Access keys: the owner's key (APP_ACCESS_KEY) may do everything; a member's key (issued in
Configure → Members, services/members.py) may do what their role allows. Either opens the
dashboard and the API.

- Browser: POST /api/auth/login with a key → a random session token in an HttpOnly
  cookie (stored hashed) + a per-session CSRF token. The key never lives in the browser.
- API clients: `Authorization: Bearer <key>` on every request; no cookie, no CSRF.

Each session remembers which key opened it, so changing APP_ACCESS_KEY signs the owner's
browsers out, and a member's new key (or their removal) signs out theirs. A member's role
and its permissions are read on every request, so a change applies to their next one.
Failed logins are throttled per ip.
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
# Who a key is: the member ({"id", "name", "email"}), their role ({"id", "name"}) and what it
# may do. The owner is no member and has no role.
OWNER: dict[str, Any] = {"member": None, "role": None, "permissions": ALL}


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


def member_key_id(key_hash: str) -> str:
    """A member session's fingerprint of the key that opened it: its stored hash's start, so
    a session opened just before the key changed never outlives it."""
    return key_hash[:16]


def key_matches(candidate: str) -> bool:
    key = _key()
    return bool(key) and secrets.compare_digest(digest(candidate), digest(key))


def _member_access(row: Any) -> dict[str, Any]:
    return {
        "member": {"id": row["member_id"], "name": row["name"], "email": row["email"]},
        "role": {"id": row["role_id"], "name": row["role_name"]},
        "permissions": parse(loads(row["permissions"], [])),
    }


def _member_by_key(db: Connection, key: str) -> Any:
    return db.execute(
        "SELECT m.id AS member_id, m.name, m.email, m.key_hash, m.last_seen_at,"
        " r.id AS role_id, r.name AS role_name, r.permissions"
        " FROM sys_members m JOIN sys_roles r ON r.id = m.role_id WHERE m.key_hash=?",
        (digest(key),),
    ).fetchone()


def bearer(db: Connection, key: str) -> dict[str, Any] | None:
    """Who an `Authorization: Bearer` key is: the owner, a member, or nobody (None). An
    invite's first use of its key makes it a member (last_seen_at); later uses write nothing."""
    if key_matches(key):
        return OWNER
    row = _member_by_key(db, key)
    if row is None:
        return None
    if row["last_seen_at"] is None:
        db.execute(
            "UPDATE sys_members SET last_seen_at=? WHERE id=? AND last_seen_at IS NULL",
            (stamp(), row["member_id"]),
        )
    return _member_access(row)


def login(db: Connection, key: str, ip: str = "") -> Session | Literal["locked", "invalid"]:
    """Returns a status instead of raising so attempt rows still commit."""
    now = time.time()
    db.execute("DELETE FROM sys_login_attempts WHERE attempted_at < ?", (now - WINDOW_SECONDS,))
    failures = db.execute(
        "SELECT COUNT(*) FROM sys_login_attempts WHERE ip=? AND attempted_at >= ?",
        (ip, now - WINDOW_SECONDS),
    ).scalar()
    if failures >= MAX_PER_IP:
        return "locked"
    owner_key = key_matches(key)
    member = None if owner_key else _member_by_key(db, key)
    if not owner_key and member is None:
        db.execute(
            "INSERT INTO sys_login_attempts (id, ip, attempted_at) VALUES (?,?,?)",
            (uid(), ip, now),
        )
        return "invalid"
    owner = key_id(_key())
    db.execute("DELETE FROM sys_login_attempts WHERE ip=?", (ip,))
    # Expired sessions go, and the owner's opened with a key that has since changed.
    db.execute(
        "DELETE FROM sys_sessions WHERE expires_at < ? OR (member_id IS NULL AND key_id <> ?)",
        (now, owner),
    )
    if member:
        db.execute(
            "UPDATE sys_members SET last_seen_at=? WHERE id=?", (stamp(), member["member_id"])
        )
    max_age = get_settings().session_hours * 3600
    token, csrf = new_token(), new_token()
    db.execute(
        "INSERT INTO sys_sessions (token_hash, key_id, csrf_token, expires_at, created_at,"
        " member_id) VALUES (?,?,?,?,?,?)",
        (
            digest(token),
            member_key_id(member["key_hash"]) if member else owner,
            csrf,
            now + max_age,
            stamp(),
            member["member_id"] if member else None,
        ),
    )
    return Session(token, csrf, max_age, _member_access(member) if member else OWNER)


def logout(db: Connection, token: str) -> None:
    if token:
        db.execute("DELETE FROM sys_sessions WHERE token_hash=?", (digest(token),))


def session_for(db: Connection, token: str) -> dict[str, Any] | None:
    """The live session for a cookie token, opened with a key that still holds: the owner's
    current one, or its member's current one. Its csrf_token, member, role and permissions."""
    if not token:
        return None
    row = db.execute(
        "SELECT s.csrf_token, s.key_id, s.member_id, m.name, m.email, m.key_hash,"
        " r.id AS role_id, r.name AS role_name, r.permissions"
        " FROM sys_sessions s LEFT JOIN sys_members m ON m.id = s.member_id"
        " LEFT JOIN sys_roles r ON r.id = m.role_id"
        " WHERE s.token_hash=? AND s.expires_at > ?",
        (digest(token), time.time()),
    ).fetchone()
    if not row:
        return None
    if row["member_id"] is None:
        key = _key()
        live = bool(key) and row["key_id"] == key_id(key)
        return {"csrf_token": row["csrf_token"], **OWNER} if live else None
    if row["key_hash"] is None or row["key_id"] != member_key_id(row["key_hash"]):
        return None  # its member is gone, or has a new key
    return {"csrf_token": row["csrf_token"], **_member_access(row)}
