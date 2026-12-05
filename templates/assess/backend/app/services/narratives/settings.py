"""The narratives module's workspace settings (sys_narrative_settings): the language every
narrative is written in.

The prompts' instructions are English; the payload names the output language, so a
change makes every paragraph written in the other one stale (its payload differs). A run
pins the language it was queued with. A key without a row reads as its default.

Spec: docs/narratives.md §15.
"""

from typing import Any

from app.core.exceptions import Unprocessable
from app.core.utils import dumps, loads, stamp
from app.db.session import Connection, IntegrityError
from app.services import audit

# Output languages: code → the name payloads carry. checks.FORBIDDEN has a word list for each.
LANGUAGES = {"en": "English", "id": "Indonesian"}
DEFAULTS: dict[str, Any] = {"language": "en"}
ENTITY = "narrative_settings"


def get_all(db: Connection) -> dict[str, Any]:
    rows = db.execute("SELECT `key`, value FROM sys_narrative_settings").fetchall()
    stored = {row["key"]: loads(row["value"]) for row in rows if row["key"] in DEFAULTS}
    found = {**DEFAULTS, **{k: v for k, v in stored.items() if v is not None}}
    if found["language"] not in LANGUAGES:  # a code a later version dropped
        found["language"] = DEFAULTS["language"]
    return found


def language(db: Connection) -> str:
    return get_all(db)["language"]


def public(db: Connection) -> dict[str, Any]:
    return {**get_all(db), "languages": [{"code": k, "name": v} for k, v in LANGUAGES.items()]}


def update(db: Connection, actor: dict[str, Any], *, language: str, by: str) -> dict[str, Any]:
    if language not in LANGUAGES:
        raise Unprocessable(f"The output language is one of {', '.join(LANGUAGES)}.")
    current = get_all(db)
    if current["language"] != language:
        _put(db, "language", language, by)
        audit.record(
            db,
            actor,
            ENTITY,
            "narrative.settings_updated",
            {"by": by, "language": {"from": current["language"], "to": language}},
        )
    return public(db)


def _put(db: Connection, key: str, value: Any, by: str) -> None:
    now = stamp()
    sql = "UPDATE sys_narrative_settings SET value=?, updated_by=?, updated_at=? WHERE `key`=?"
    if db.execute(sql, (dumps(value), by, now, key)).rowcount:
        return
    try:
        db.execute(
            "INSERT INTO sys_narrative_settings (`key`, value, updated_by, updated_at)"
            " VALUES (?,?,?,?)",
            (key, dumps(value), by, now),
        )
    except IntegrityError:  # another request inserted it first: ours is the later write
        db.execute(sql, (dumps(value), by, now, key))
