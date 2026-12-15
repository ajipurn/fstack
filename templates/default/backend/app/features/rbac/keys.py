"""Who a member's key is, for the core's sign-in, sessions and Bearer keys
(app/services/auth.py reads this module through `keyring()`): the member it was issued to,
their role and what that role may do, read on every request, so a change applies to their
next one."""

from typing import Any

from app.core.permissions import parse
from app.core.security import digest
from app.core.utils import loads, stamp
from app.db.session import Connection
from app.services.auth import Access, Holder

# A member with their role: what a key opens.
MEMBER = (
    "SELECT m.id AS member_id, m.name, m.key_hash,"
    " r.id AS role_id, r.name AS role_name, r.permissions"
    " FROM sys_members m JOIN sys_roles r ON r.id = m.role_id"
)


def fingerprint(key_hash: str) -> str:
    """A member session's fingerprint of the key that opened it: its stored hash's start, so
    a session opened just before the key changed never outlives it."""
    return key_hash[:16]


def _access(row: Any) -> Access:
    return {
        "member": {"id": row["member_id"], "name": row["name"]},
        "role": {"id": row["role_id"], "name": row["role_name"]},
        "permissions": parse(loads(row["permissions"], [])),
    }


def holder(db: Connection, key: str) -> Holder | None:
    """The member whose key this is, or None. It writes nothing: their last_seen_at is their
    last sign-in (`signed_in`)."""
    row = db.execute(f"{MEMBER} WHERE m.key_hash=?", (digest(key),)).fetchone()
    if not row:
        return None
    return {
        "member_id": row["member_id"],
        "key_id": fingerprint(row["key_hash"]),
        "access": _access(row),
    }


def resume(db: Connection, member_id: str, key_id: str) -> Access | None:
    """What a session's member may do now, or None once they are gone or have a new key."""
    row = db.execute(f"{MEMBER} WHERE m.id=?", (member_id,)).fetchone()
    if not row or fingerprint(row["key_hash"]) != key_id:
        return None
    return _access(row)


def signed_in(db: Connection, member_id: str) -> None:
    db.execute("UPDATE sys_members SET last_seen_at=? WHERE id=?", (stamp(), member_id))
