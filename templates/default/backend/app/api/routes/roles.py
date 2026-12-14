"""Roles and their keys (Configure → Roles). Every route needs roles.manage, and a role
that has it can change any role, its own too: it is as good as the owner's key."""

from fastapi import APIRouter

from app.api.deps import DB, Actor, allowed
from app.core.permissions import Permission
from app.schemas.models import RoleWrite
from app.services import roles

router = APIRouter(
    prefix="/api/roles", tags=["roles"], dependencies=[allowed(Permission.ROLES_MANAGE)]
)


@router.get("/permissions")
def permissions(_: Actor):
    """Every permission a role can have, with its area and title (the dashboard's checklist)."""
    return roles.catalog()


@router.get("")
def list_roles(db: DB, _: Actor):
    return roles.list_roles(db)


@router.post("", status_code=201)
def create_role(body: RoleWrite, db: DB, actor: Actor):
    """A role with no key yet: issue one with POST /api/roles/{id}/key."""
    return roles.create(db, actor, body)


@router.put("/{role_id}")
def update_role(role_id: str, body: RoleWrite, db: DB, actor: Actor):
    """Its sessions and key carry on; the new permissions apply to their next request."""
    return roles.update(db, actor, role_id, body)


@router.delete("/{role_id}", status_code=204)
def delete_role(role_id: str, db: DB, actor: Actor):
    """Its key stops working and its sessions end."""
    roles.delete(db, actor, role_id)


@router.post("/{role_id}/key", status_code=201)
def issue_key(role_id: str, db: DB, actor: Actor):
    """A new key, shown this once (`{"key": …}`). A key the role had stops working, and the
    sessions it opened end."""
    return roles.issue_key(db, actor, role_id)


@router.delete("/{role_id}/key", status_code=204)
def revoke_key(role_id: str, db: DB, actor: Actor):
    """The role keeps its permissions and has no key: nobody can sign in as it."""
    roles.revoke_key(db, actor, role_id)
