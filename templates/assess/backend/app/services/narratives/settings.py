"""The narratives module's workspace setting: the language every narrative is written in.

It is the core's `sys_settings` key `narrative_language` (a JSON value, like the core's
own keys). The core's settings service reads only the keys it knows, so this one never
shows in GET /api/settings, and a key with no row reads as its default.

The prompts' instructions are English; the payload names the output language, so a
change makes every paragraph written in the other one stale (its payload differs). A run
pins the language it was queued with.

Spec: docs/narratives.md §15.
"""

from typing import Any

from app.core.exceptions import Unprocessable
from app.core.utils import dumps, loads, stamp
from app.db.session import Connection, IntegrityError
from app.services import audit

# Output languages: code → the name payloads carry. checks.FORBIDDEN has a word list for each.
LANGUAGES = {"en": "English", "id": "Indonesian"}
DEFAULT = "en"
KEY = "narrative_language"  # in sys_settings
ENTITY = f"setting:{KEY}"


def language(db: Connection) -> str:
    row = db.execute("SELECT value FROM sys_settings WHERE `key`=?", (KEY,)).fetchone()
    found = loads(row["value"]) if row else None
    return found if found in LANGUAGES else DEFAULT  # unset, or a code a later version dropped


def public(db: Connection) -> dict[str, Any]:
    return {
        "language": language(db),
        "languages": [{"code": k, "name": v} for k, v in LANGUAGES.items()],
    }


def update(db: Connection, actor: dict[str, Any], *, language: str, by: str) -> dict[str, Any]:
    if language not in LANGUAGES:
        raise Unprocessable(f"The output language is one of {', '.join(LANGUAGES)}.")
    current = public(db)["language"]
    if current != language:
        _put(db, actor, language)
        audit.record(
            db,
            actor,
            ENTITY,
            "narrative.settings_updated",
            {"by": by, "language": {"from": current, "to": language}},
        )
    return public(db)


def _put(db: Connection, actor: dict[str, Any], value: Any) -> None:
    """The core's upsert (services/settings.py): `updated_by` is the actor, as there; the
    reviewer is in the audit row."""
    now, by = stamp(), actor.get("id")
    sql = "UPDATE sys_settings SET value=?, updated_at=?, updated_by=? WHERE `key`=?"
    if db.execute(sql, (dumps(value), now, by, KEY)).rowcount:
        return
    try:
        db.execute(
            "INSERT INTO sys_settings (`key`, value, updated_at, updated_by) VALUES (?,?,?,?)",
            (KEY, dumps(value), now, by),
        )
    except IntegrityError:  # another request inserted it first: ours is the later write
        db.execute(sql, (dumps(value), now, by, KEY))
