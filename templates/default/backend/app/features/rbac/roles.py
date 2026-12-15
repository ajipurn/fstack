"""Roles: what a member may do (core/permissions). Revision 0017 makes Admin, Editor and
Viewer; they can be edited and deleted like any role made here. The owner's key
(APP_ACCESS_KEY) is no member and has no role: it may do everything.

A permission edit applies to the role's members on their next request: every request reads
its member's role (keys.py). A role that still has members can't be deleted.
"""

from typing import Any

from app.core.exceptions import Conflict, NotFound
from app.core.permissions import ordered, parse, registry
from app.core.utils import dumps, loads, stamp, uid
from app.db.session import Connection, IntegrityError
from app.features.rbac.schemas import RoleWrite
from app.services import audit

TAKEN = "A role with this name already exists."
IN_USE = "Move its members to another role first."
# Each role with how many members hold it.
ROLES = (
    "SELECT r.*, (SELECT COUNT(*) FROM sys_members m WHERE m.role_id = r.id) AS members"
    " FROM sys_roles r"
)


def catalog() -> list[dict[str, str]]:
    """Every permission there is, a feature's too, for the dashboard's checklist."""
    return [
        {"permission": spec.permission, "area": spec.area, "title": spec.title}
        for spec in registry()
    ]


def _public(row: Any) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "permissions": ordered(parse(loads(row["permissions"], []))),
        "members": row["members"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def list_roles(db: Connection) -> list[dict[str, Any]]:
    return [_public(r) for r in db.execute(f"{ROLES} ORDER BY r.name").fetchall()]


def get(db: Connection, role_id: str) -> dict[str, Any]:
    row = db.execute(f"{ROLES} WHERE r.id=?", (role_id,)).fetchone()
    if not row:
        raise NotFound("Role not found.")
    return _public(row)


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


def delete(db: Connection, actor: dict[str, Any], role_id: str) -> None:
    role = get(db, role_id)
    if role["members"]:
        raise Conflict(IN_USE)
    try:
        db.execute("DELETE FROM sys_roles WHERE id=?", (role_id,))
    except IntegrityError:  # someone was given it meanwhile: sys_members' foreign key
        raise Conflict(IN_USE) from None
    audit.record(db, actor, f"role:{role_id}", "role.deleted", {"name": role["name"]})
