"""Members and roles' API: Configure → Members under /api/members and Configure → Roles under
/api/roles, as before they were a feature. One router holds both, so its prefix is /api.
Every route needs roles.manage: a member whose role has it can change anyone's role and
every role, their own too, so it is as good as the owner's key."""

from fastapi import APIRouter

from app.api.deps import DB, Actor, allowed
from app.features.rbac import members, roles
from app.features.rbac.permissions import RbacPermission
from app.features.rbac.schemas import MemberWrite, NewMembers, RoleWrite

members_router = APIRouter(prefix="/members", tags=["members"])
roles_router = APIRouter(prefix="/roles", tags=["roles"])


@members_router.get("")
def list_members(db: DB, _: Actor):
    """Every member; last_seen_at is null until their first sign-in."""
    return members.list_members(db)


@members_router.post("", status_code=201)
def create_members(body: NewMembers, db: DB, actor: Actor):
    """A member per name, each with a key of their own, returned this once
    ([{"id", "name", "key"}]). Hand each key over yourself."""
    return members.create(db, actor, body)


@members_router.put("/{member_id}")
def update_member(member_id: str, body: MemberWrite, db: DB, actor: Actor):
    """Their sessions carry on; the new role applies to their next request."""
    return members.update(db, actor, member_id, body)


@members_router.delete("/{member_id}", status_code=204)
def remove_member(member_id: str, db: DB, actor: Actor):
    """Their key stops working and their sessions end."""
    members.remove(db, actor, member_id)


@members_router.post("/{member_id}/key", status_code=201)
def issue_key(member_id: str, db: DB, actor: Actor):
    """A new key, shown this once (`{"key": …}`). The old one stops working, and the
    sessions it opened end."""
    return members.issue_key(db, actor, member_id)


@roles_router.get("/permissions")
def permissions(_: Actor):
    """Every permission a role can have, with its area and title (the dashboard's checklist)."""
    return roles.catalog()


@roles_router.get("")
def list_roles(db: DB, _: Actor):
    return roles.list_roles(db)


@roles_router.post("", status_code=201)
def create_role(body: RoleWrite, db: DB, actor: Actor):
    return roles.create(db, actor, body)


@roles_router.put("/{role_id}")
def update_role(role_id: str, body: RoleWrite, db: DB, actor: Actor):
    """Its members' sessions carry on; the new permissions apply to their next request."""
    return roles.update(db, actor, role_id, body)


@roles_router.delete("/{role_id}", status_code=204)
def delete_role(role_id: str, db: DB, actor: Actor):
    """Only a role nobody holds: 409 while it has members."""
    roles.delete(db, actor, role_id)


router = APIRouter(prefix="/api", dependencies=[allowed(RbacPermission.MANAGE)])
router.include_router(members_router)
router.include_router(roles_router)
