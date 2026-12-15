"""Access keys: the owner's key (APP_ACCESS_KEY) may do everything. Any other key is someone's
only when a feature's keys module says whose (`keyring()`): a member, whose role says what it
may do. Without one, the owner's key is the only key. Either kind opens the dashboard and the
API.

- Browser: POST /api/auth/login with a key → a random session token in an HttpOnly
  cookie (stored hashed) + a per-session CSRF token. The key never lives in the browser.
- API clients: `Authorization: Bearer <key>` on every request; no cookie, no CSRF.

Each session remembers which key opened it, so changing APP_ACCESS_KEY signs the owner's
browsers out, and a member's new key (or their removal) signs out theirs. Who a member is,
and what they may do, is asked again on every request, so a change applies to their next
one. Failed logins are throttled per ip.
"""

import secrets
import time
from dataclasses import dataclass
from types import ModuleType
from typing import Any, Literal, TypedDict

from app.core.config import get_settings
from app.core.discover import parts
from app.core.permissions import everything
from app.core.security import digest, new_token
from app.core.utils import stamp, uid
from app.db.session import Connection

MAX_PER_IP = 20  # failed logins per ip per window
WINDOW_SECONDS = 15 * 60

DASHBOARD = {"id": "dashboard"}  # actor for browser sessions
API = {"id": "api"}  # actor for bearer-key requests

# What a feature's keys module has: see `keyring()`.
KEYS = ("holder", "resume", "signed_in")


class Access(TypedDict):
    """Who a key is: its member ({"id", "name"}) and their role ({"id", "name"}), both None
    for the owner's key, and what it may do."""

    member: dict[str, str] | None
    role: dict[str, str] | None
    permissions: frozenset[str]


class Holder(TypedDict):
    """A key a feature's keys module knows: its member, as sessions and audit events keep them
    (`member_id`), the fingerprint a session keeps of that key (`key_id`, which `resume`
    checks), and what it may do."""

    member_id: str
    key_id: str
    access: Access


def owner_access() -> Access:
    """Who the owner's key is: no member, no role, and every permission the registry lists,
    read when called."""
    return {"member": None, "role": None, "permissions": everything()}


def keyring() -> ModuleType | None:
    """The module that says who a key other than the owner's is: a feature's `keys.py`, with
    `holder(db, key)`, a `Holder` or None, writing nothing; `resume(db, member_id, key_id)`,
    the `Access` a session's member has now, or None once they are gone or have a new key;
    and `signed_in(db, member_id)`, at each sign-in. None without one: then only the owner's
    key opens anything, and a session that names a member is no one's. Two are an error
    naming them, and so is one without those three."""
    found = parts("keys")
    if len(found) > 1:
        names = ", ".join(module.__name__ for module in found)
        raise RuntimeError(f"{names} each say who a key is: a project has one keys module.")
    for module in found:
        if missing := [name for name in KEYS if not callable(getattr(module, name, None))]:
            raise RuntimeError(
                f"{module.__name__} has no {', '.join(missing)}: a feature's keys module says"
                " who a key is."
            )
    return found[0] if found else None


@dataclass(frozen=True)
class Session:
    token: str
    csrf_token: str
    max_age: int
    access: Access


def _key() -> str:
    return get_settings().access_key.strip()


def key_id(key: str) -> str:
    """Short fingerprint of the owner's key that opened a session (never the key itself)."""
    return digest(f"session:{key}")[:16]


def key_matches(candidate: str) -> bool:
    key = _key()
    return bool(key) and secrets.compare_digest(digest(candidate), digest(key))


def end_sessions(db: Connection, member_id: str) -> None:
    """Ends the sessions of `member_id`. The keys module's feature calls it in the transaction
    that removes them or gives them a new key."""
    db.execute("DELETE FROM sys_sessions WHERE member_id=?", (member_id,))


def bearer(db: Connection, key: str) -> Access | None:
    """Who an `Authorization: Bearer` key is: the owner, a member, or nobody (None). It
    writes nothing: only signing in tells the keys module (`signed_in`)."""
    if key_matches(key):
        return owner_access()
    keys = keyring()
    holder = keys.holder(db, key) if keys else None
    return holder["access"] if holder else None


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
    keys = None if owner_key else keyring()
    holder = keys.holder(db, key) if keys else None
    if not owner_key and holder is None:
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
    if keys and holder:
        keys.signed_in(db, holder["member_id"])
    max_age = get_settings().session_hours * 3600
    token, csrf = new_token(), new_token()
    db.execute(
        "INSERT INTO sys_sessions (token_hash, key_id, csrf_token, expires_at, created_at,"
        " member_id) VALUES (?,?,?,?,?,?)",
        (
            digest(token),
            holder["key_id"] if holder else owner,
            csrf,
            now + max_age,
            stamp(),
            holder["member_id"] if holder else None,
        ),
    )
    return Session(token, csrf, max_age, holder["access"] if holder else owner_access())


def logout(db: Connection, token: str) -> None:
    if token:
        db.execute("DELETE FROM sys_sessions WHERE token_hash=?", (digest(token),))


def session_for(db: Connection, token: str) -> dict[str, Any] | None:
    """The live session for a cookie token, opened with a key that still holds: the owner's
    current one, or its member's current one. Its csrf_token, member, role and permissions."""
    if not token:
        return None
    row = db.execute(
        "SELECT csrf_token, key_id, member_id FROM sys_sessions"
        " WHERE token_hash=? AND expires_at > ?",
        (digest(token), time.time()),
    ).fetchone()
    if not row:
        return None
    if row["member_id"] is None:
        key = _key()
        live = bool(key) and row["key_id"] == key_id(key)
        access = owner_access() if live else None
    else:
        keys = keyring()
        access = keys.resume(db, row["member_id"], row["key_id"]) if keys else None
    return {"csrf_token": row["csrf_token"], **access} if access else None
