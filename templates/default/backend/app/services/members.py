"""Members: the people who may sign in, each a name, one role (services/roles.py) and a key
of their own. No two have the same name, whatever its case. The owner's key
(APP_ACCESS_KEY) is no member, and nothing here changes it.

A member exists as soon as they are created. Their key is made here, shown once, and only
its hash is kept: the owner hands each key over. Removing a member or issuing them a new
key ends their sessions in the same transaction (auth.session_for checks the key too). A
role change needs no such step: every request reads the member's role.
"""

from typing import Any

from app.core.exceptions import Conflict, NotFound
from app.core.security import digest, new_token
from app.core.utils import stamp, uid
from app.db.session import Connection, IntegrityError
from app.schemas.models import MemberWrite, NewMembers
from app.services import audit, roles


def _public(row: Any) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "role_id": row["role_id"],
        "last_seen_at": row["last_seen_at"],
        "key_created_at": row["key_created_at"],
        "created_at": row["created_at"],
    }


def list_members(db: Connection) -> list[dict[str, Any]]:
    """Every member, oldest first (by name when added together); last_seen_at is null until
    their first sign-in."""
    rows = db.execute("SELECT * FROM sys_members ORDER BY created_at, name").fetchall()
    return [_public(row) for row in rows]


def get_row(db: Connection, member_id: str) -> dict[str, Any]:
    row = db.execute("SELECT * FROM sys_members WHERE id=?", (member_id,)).fetchone()
    if not row:
        raise NotFound("Member not found.")
    return dict(row)


def _refuse_taken(db: Connection, names: list[str], but: str = "") -> None:
    """A 409 naming the members other than `but` who already have one of `names`, whatever
    its case. SQLite's lower() knows only ASCII, so Python compares."""
    wanted = {name.casefold() for name in names}
    rows = db.execute("SELECT id, name FROM sys_members ORDER BY created_at, name").fetchall()
    taken = [r["name"] for r in rows if r["name"].casefold() in wanted and r["id"] != but]
    if taken:
        raise Conflict(_already(taken))


def create(db: Connection, actor: dict[str, Any], body: NewMembers) -> list[dict[str, str]]:
    """A member for each name, with `role_id`; each one's key is returned this once
    ([{"id", "name", "key"}]). A name a member already has is a 409 naming them, and
    nobody is created."""
    roles.get(db, body.role_id)
    _refuse_taken(db, body.names)
    now, made = stamp(), []
    for name in body.names:
        member_id, key = uid(), new_token()
        try:
            db.execute(
                "INSERT INTO sys_members (id, name, role_id, key_hash, key_created_at,"
                " created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
                (member_id, name, body.role_id, digest(key), now, actor["id"], now, now),
            )
        except IntegrityError:  # added meanwhile
            raise Conflict(_already([name])) from None
        audit.record(
            db,
            actor,
            f"member:{member_id}",
            "member.created",
            {"name": name, "role_id": body.role_id},
        )
        made.append({"id": member_id, "name": name, "key": key})
    return made


def _already(names: list[str]) -> str:
    if len(names) == 1:
        return f"{names[0]} is already a member."
    return f"{', '.join(names[:-1])} and {names[-1]} are already members."


def update(
    db: Connection, actor: dict[str, Any], member_id: str, body: MemberWrite
) -> dict[str, Any]:
    """A new role (and name). Their sessions carry on; the role applies to their next request."""
    before = get_row(db, member_id)
    roles.get(db, body.role_id)
    name = body.name or before["name"]
    _refuse_taken(db, [name], but=member_id)
    try:
        db.execute(
            "UPDATE sys_members SET role_id=?, name=?, updated_at=? WHERE id=?",
            (body.role_id, name, stamp(), member_id),
        )
    except IntegrityError:  # taken meanwhile
        raise Conflict(_already([name])) from None
    detail = {"role_id": body.role_id, "was": before["role_id"], "name": name}
    audit.record(db, actor, f"member:{member_id}", "member.updated", detail)
    return _public(get_row(db, member_id))


def _end_sessions(db: Connection, member_id: str) -> None:
    db.execute("DELETE FROM sys_sessions WHERE member_id=?", (member_id,))


def remove(db: Connection, actor: dict[str, Any], member_id: str) -> None:
    """Their key stops working and their sessions end."""
    row = get_row(db, member_id)
    _end_sessions(db, member_id)
    db.execute("DELETE FROM sys_members WHERE id=?", (member_id,))
    audit.record(db, actor, f"member:{member_id}", "member.removed", {"name": row["name"]})


def issue_key(db: Connection, actor: dict[str, Any], member_id: str) -> dict[str, str]:
    """A new key, returned this once. The old one stops working, and so do its sessions."""
    get_row(db, member_id)
    key, now = new_token(), stamp()
    _end_sessions(db, member_id)
    db.execute(
        "UPDATE sys_members SET key_hash=?, key_created_at=?, updated_at=? WHERE id=?",
        (digest(key), now, now, member_id),
    )
    audit.record(db, actor, f"member:{member_id}", "member.key_issued")
    return {"key": key}
