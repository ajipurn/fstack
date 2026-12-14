"""Roles: what a key may do (core/permissions) and the key that signs in as it. The owner's
key (APP_ACCESS_KEY) is no role: it may do everything, and nothing here changes it.

A role has at most one key. It is made here, shown once, and only its hash is kept. A new
key, a revoked one or a deleted role ends the sessions the old key opened, in the same
transaction (auth.session_for checks the key too). Permission edits need no such step:
every request reads its role's permissions.
"""

from typing import Any

from app.core.exceptions import Conflict, NotFound
from app.core.permissions import ALL, REGISTRY, Permission, ordered, parse
from app.core.security import digest, new_token
from app.core.utils import dumps, loads, stamp, uid
from app.db.session import Connection, IntegrityError
from app.schemas.models import RoleWrite
from app.services import audit

P = Permission
# The roles a new workspace starts with (`uv run tasks.py seed`), with no keys yet.
DEFAULTS: dict[str, frozenset[Permission]] = {
    "Admin": ALL,
    "Editor": ALL
    - {
        P.PROVIDERS_MANAGE,
        P.MODELS_MANAGE,
        P.SETTINGS_EDIT,
        P.USAGE_MANAGE,
        P.ROLES_MANAGE,
        P.JOBS_MANAGE,
    },
    "Viewer": frozenset(p for p in Permission if p.endswith(".view")),
}
TAKEN = "A role with this name already exists."


def catalog() -> list[dict[str, str]]:
    """Every permission there is, for the dashboard's checklist."""
    return [
        {"permission": spec.permission, "area": spec.area, "title": spec.title} for spec in REGISTRY
    ]


def _public(row: Any) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "permissions": ordered(parse(loads(row["permissions"], []))),
        "has_key": row["key_hash"] is not None,
        "key_created_at": row["key_created_at"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def list_roles(db: Connection) -> list[dict[str, Any]]:
    return [_public(r) for r in db.execute("SELECT * FROM sys_roles ORDER BY name").fetchall()]


def get_row(db: Connection, role_id: str) -> dict[str, Any]:
    row = db.execute("SELECT * FROM sys_roles WHERE id=?", (role_id,)).fetchone()
    if not row:
        raise NotFound("Role not found.")
    return dict(row)


def get(db: Connection, role_id: str) -> dict[str, Any]:
    return _public(get_row(db, role_id))


def create(db: Connection, actor: dict[str, Any], body: RoleWrite) -> dict[str, Any]:
    role_id, now = uid(), stamp()
    try:
        db.execute(
            "INSERT INTO sys_roles (id, name, permissions, created_by, created_at, updated_at)"
            " VALUES (?,?,?,?,?,?)",
            (role_id, body.name, dumps(ordered(body.permissions)), actor["id"], now, now),
        )
    except IntegrityError:
        raise Conflict(TAKEN) from None
    audit.record(db, actor, f"role:{role_id}", "role.created", {"name": body.name})
    return get(db, role_id)


def update(db: Connection, actor: dict[str, Any], role_id: str, body: RoleWrite) -> dict[str, Any]:
    before = get(db, role_id)
    try:
        db.execute(
            "UPDATE sys_roles SET name=?, permissions=?, updated_at=? WHERE id=?",
            (body.name, dumps(ordered(body.permissions)), stamp(), role_id),
        )
    except IntegrityError:
        raise Conflict(TAKEN) from None
    after = get(db, role_id)
    added = [p for p in after["permissions"] if p not in before["permissions"]]
    removed = [p for p in before["permissions"] if p not in after["permissions"]]
    detail = {"name": body.name, "added": added, "removed": removed}
    audit.record(db, actor, f"role:{role_id}", "role.updated", detail)
    return after


def _end_sessions(db: Connection, role_id: str) -> None:
    db.execute("DELETE FROM sys_sessions WHERE role_id=?", (role_id,))


def delete(db: Connection, actor: dict[str, Any], role_id: str) -> None:
    row = get_row(db, role_id)
    _end_sessions(db, role_id)
    db.execute("DELETE FROM sys_roles WHERE id=?", (role_id,))
    audit.record(db, actor, f"role:{role_id}", "role.deleted", {"name": row["name"]})


def issue_key(db: Connection, actor: dict[str, Any], role_id: str) -> dict[str, str]:
    """A new key for the role, returned this once; one it had stops working, and so do the
    sessions it opened."""
    row = get_row(db, role_id)
    key, now = new_token(), stamp()
    _end_sessions(db, role_id)
    db.execute(
        "UPDATE sys_roles SET key_hash=?, key_created_at=?, updated_at=? WHERE id=?",
        (digest(key), now, now, role_id),
    )
    rotated = row["key_hash"] is not None
    audit.record(db, actor, f"role:{role_id}", "role.key_issued", {"rotated": rotated})
    return {"key": key}


def revoke_key(db: Connection, actor: dict[str, Any], role_id: str) -> None:
    get_row(db, role_id)
    _end_sessions(db, role_id)
    db.execute(
        "UPDATE sys_roles SET key_hash=NULL, key_created_at=NULL, updated_at=? WHERE id=?",
        (stamp(), role_id),
    )
    audit.record(db, actor, f"role:{role_id}", "role.key_revoked")


def seed(db: Connection) -> list[str]:
    """DEFAULTS, when the workspace has no role yet. The names it made."""
    if db.execute("SELECT 1 FROM sys_roles LIMIT 1").fetchone():
        return []
    system = {"id": None}
    for name, permissions in DEFAULTS.items():
        create(db, system, RoleWrite(name=name, permissions=ordered(permissions)))
    return list(DEFAULTS)
