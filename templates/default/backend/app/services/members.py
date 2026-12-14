"""Members: the people who may sign in, each with one role (services/roles.py) and a key of
their own. The owner's key (APP_ACCESS_KEY) is no member, and nothing here changes it.

A key is made here, shown once, and only its hash is kept. Nothing is emailed: the owner
hands each key over. A member whose key was never used (last_seen_at NULL) is an invite;
its first use, a sign-in or a Bearer call (services/auth.py), makes it a member. Removing a
member or issuing them a new key ends their sessions in the same transaction
(auth.session_for checks the key too). A role change needs no such step: every request
reads the member's role.
"""

import re
from typing import Any

from app.core.exceptions import Conflict, NotFound
from app.core.security import digest, new_token
from app.core.utils import stamp, uid
from app.db.session import Connection, IntegrityError
from app.schemas.models import MemberInvite, MemberWrite
from app.services import audit, roles


def _public(row: Any) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "email": row["email"],
        "role_id": row["role_id"],
        "last_seen_at": row["last_seen_at"],
        "key_created_at": row["key_created_at"],
        "created_at": row["created_at"],
    }


def list_members(db: Connection) -> dict[str, list[dict[str, Any]]]:
    """Who has used their key (`members`) and who hasn't yet (`invites`)."""
    rows = [
        _public(r) for r in db.execute("SELECT * FROM sys_members ORDER BY created_at").fetchall()
    ]
    return {
        "members": [r for r in rows if r["last_seen_at"]],
        "invites": [r for r in rows if not r["last_seen_at"]],
    }


def get_row(db: Connection, member_id: str) -> dict[str, Any]:
    row = db.execute("SELECT * FROM sys_members WHERE id=?", (member_id,)).fetchone()
    if not row:
        raise NotFound("Member not found.")
    return dict(row)


def name_from(email: str) -> str:
    """A name to start with, from the address: jordan.blake@… → Jordan Blake."""
    local = email.split("@")[0].split("+")[0]
    words = [word.capitalize() for word in re.split(r"[._-]+", local) if word]
    return " ".join(words) or email


def invite(db: Connection, actor: dict[str, Any], body: MemberInvite) -> list[dict[str, str]]:
    """A member for each address, with `role_id`, as an invite; each one's key is returned
    this once ([{"id", "email", "key"}]). An address that is already a member's or an
    invite's is a 409 naming it, and nobody is invited."""
    roles.get(db, body.role_id)
    marks = ",".join("?" * len(body.emails))
    held = db.execute(
        f"SELECT email FROM sys_members WHERE email IN ({marks})", body.emails
    ).fetchall()
    if held:
        raise Conflict(_already([row["email"] for row in held]))
    now, made = stamp(), []
    for email in body.emails:
        member_id, key = uid(), new_token()
        try:
            db.execute(
                "INSERT INTO sys_members (id, name, email, role_id, key_hash, key_created_at,"
                " created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
                (
                    member_id,
                    name_from(email),
                    email,
                    body.role_id,
                    digest(key),
                    now,
                    actor["id"],
                    now,
                    now,
                ),
            )
        except IntegrityError:  # invited meanwhile
            raise Conflict(_already([email])) from None
        audit.record(
            db,
            actor,
            f"member:{member_id}",
            "member.invited",
            {"email": email, "role_id": body.role_id},
        )
        made.append({"id": member_id, "email": email, "key": key})
    return made


def _already(emails: list[str]) -> str:
    if len(emails) == 1:
        return f"{emails[0]} is already a member."
    return f"{', '.join(emails[:-1])} and {emails[-1]} are already members."


def update(
    db: Connection, actor: dict[str, Any], member_id: str, body: MemberWrite
) -> dict[str, Any]:
    """A new role (and name). Their sessions carry on; the role applies to their next request."""
    before = get_row(db, member_id)
    roles.get(db, body.role_id)
    name = body.name or before["name"]
    db.execute(
        "UPDATE sys_members SET role_id=?, name=?, updated_at=? WHERE id=?",
        (body.role_id, name, stamp(), member_id),
    )
    detail = {"role_id": body.role_id, "was": before["role_id"], "name": name}
    audit.record(db, actor, f"member:{member_id}", "member.updated", detail)
    return _public(get_row(db, member_id))


def _end_sessions(db: Connection, member_id: str) -> None:
    db.execute("DELETE FROM sys_sessions WHERE member_id=?", (member_id,))


def remove(db: Connection, actor: dict[str, Any], member_id: str) -> None:
    """A member or an invite: their key stops working and their sessions end."""
    row = get_row(db, member_id)
    _end_sessions(db, member_id)
    db.execute("DELETE FROM sys_members WHERE id=?", (member_id,))
    audit.record(db, actor, f"member:{member_id}", "member.removed", {"email": row["email"]})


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
