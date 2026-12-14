"""Workspace settings: preferences the dashboard sets for everyone (Configure → Layout).

Each key has a default here; a key with no row reads as its default, so a new setting
needs no migration. Values are JSON in `sys_settings`.
"""

from typing import Any
from zoneinfo import ZoneInfo

from app.core.utils import dumps, loads, stamp
from app.db.session import Connection, IntegrityError
from app.schemas.models import SettingsUpdate
from app.services import audit

DEFAULTS: dict[str, Any] = {
    "nav_position": "side",  # "side": sidebar on the left; "top": header with tabs
    # Appearance: pui's theme options for the whole dashboard (Configure → Appearance).
    "accent": "project",  # the project's own (`fstack new --accent`), or one of pui's
    "density": "compact",  # control heights: compact −4px, default, comfortable +4px
    "radius": "medium",  # corners: none, small, medium (pui's own), large, full
    "scale": 95,  # type, spacing and controls, in percent
    # The IANA zone the dashboard shows times in, and whose midnights start Usage's days.
    "timezone": "Asia/Jakarta",  # UTC+7
}


def get_all(db: Connection) -> dict[str, Any]:
    rows = db.execute("SELECT `key`, value FROM sys_settings").fetchall()
    stored = {row["key"]: loads(row["value"]) for row in rows if row["key"] in DEFAULTS}
    return {**DEFAULTS, **{k: v for k, v in stored.items() if v is not None}}


def zone(db: Connection) -> ZoneInfo:
    """The workspace's time zone (`timezone`): times show in it and days start at its midnight."""
    return ZoneInfo(get_all(db)["timezone"])


def update(db: Connection, actor: dict[str, Any], body: SettingsUpdate) -> dict[str, Any]:
    """Save the fields `body` sets; the rest keep their values."""
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    current = get_all(db)
    for key, value in changes.items():
        if current.get(key) == value:
            continue
        _put(db, actor, key, value)
        audit.record(
            db, actor, f"setting:{key}", "setting.updated", {"from": current.get(key), "to": value}
        )
    return get_all(db)


def _put(db: Connection, actor: dict[str, Any], key: str, value: Any) -> None:
    now, by = stamp(), actor.get("id")
    sql = "UPDATE sys_settings SET value=?, updated_at=?, updated_by=? WHERE `key`=?"
    if db.execute(sql, (dumps(value), now, by, key)).rowcount:
        return
    try:
        db.execute(
            "INSERT INTO sys_settings (`key`, value, updated_at, updated_by) VALUES (?,?,?,?)",
            (key, dumps(value), now, by),
        )
    except IntegrityError:  # another request inserted it first: ours is the later write
        db.execute(sql, (dumps(value), now, by, key))
