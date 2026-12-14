"""Members and their keys (Configure → Members). Every route needs roles.manage, as
/api/roles does: a member who has it can change anyone's role, their own too."""

from fastapi import APIRouter

from app.api.deps import DB, Actor, allowed
from app.core.permissions import Permission
from app.schemas.models import MemberInvite, MemberWrite
from app.services import members

router = APIRouter(
    prefix="/api/members", tags=["members"], dependencies=[allowed(Permission.ROLES_MANAGE)]
)


@router.get("")
def list_members(db: DB, _: Actor):
    """`members` have used their key; `invites` haven't yet."""
    return members.list_members(db)


@router.post("/invite", status_code=201)
def invite(body: MemberInvite, db: DB, actor: Actor):
    """An invite per address, each with a key of its own, returned this once
    ([{"id", "email", "key"}]). Nothing is emailed: hand each key over yourself."""
    return members.invite(db, actor, body)


@router.put("/{member_id}")
def update_member(member_id: str, body: MemberWrite, db: DB, actor: Actor):
    """Their sessions carry on; the new role applies to their next request."""
    return members.update(db, actor, member_id, body)


@router.delete("/{member_id}", status_code=204)
def remove_member(member_id: str, db: DB, actor: Actor):
    """A member or an invite: their key stops working and their sessions end."""
    members.remove(db, actor, member_id)


@router.post("/{member_id}/key", status_code=201)
def issue_key(member_id: str, db: DB, actor: Actor):
    """A new key, shown this once (`{"key": …}`). The old one stops working, and the
    sessions it opened end."""
    return members.issue_key(db, actor, member_id)
