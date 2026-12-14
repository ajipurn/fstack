"""Roles (Configure → Roles). Every route needs roles.manage, and a member whose role has it
can change any role, their own too: it is as good as the owner's key."""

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
    return roles.create(db, actor, body)


@router.put("/{role_id}")
def update_role(role_id: str, body: RoleWrite, db: DB, actor: Actor):
    """Its members' sessions carry on; the new permissions apply to their next request."""
    return roles.update(db, actor, role_id, body)


@router.delete("/{role_id}", status_code=204)
def delete_role(role_id: str, db: DB, actor: Actor):
    """Only a role nobody holds: 409 while it has members."""
    roles.delete(db, actor, role_id)
