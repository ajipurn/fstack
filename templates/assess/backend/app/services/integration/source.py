"""The workspace's rating source: where participants' competency ratings and key action marks
come from.

- `import` (the default): ratings workbooks (narratives.ratings), as without integration.
  Integration is still computed, to look at, but not published.
- `integration`: integration publishes them (compute.publish), and ratings workbooks are
  refused.

Switching to `integration` replaces every participant's ratings and marks with what
integration computed (none for a participant without results); the ratings imports stay
listed, holding no one. Switching back deletes what integration published. Both are
audited, and the dashboard says how many participants each would change first.

Spec: docs/integration.md §8.
"""

from typing import Any

from app.db.session import Connection
from app.services import audit
from app.services.integration import compute, config


def public(db: Connection) -> dict[str, Any]:
    imported = db.execute(
        "SELECT COUNT(DISTINCT participant_id) AS n FROM ("
        " SELECT r.participant_id FROM trans_competency_ratings r"
        " JOIN trans_rating_imports i ON i.id = r.import_id WHERE i.kind = 'ratings'"
        " UNION SELECT m.participant_id FROM trans_key_action_marks m"
        " JOIN trans_rating_imports i ON i.id = m.import_id WHERE i.kind = 'ratings'"
        ") held"
    ).fetchone()
    computed = db.execute(
        "SELECT status, COUNT(*) AS n FROM trans_integration_participants GROUP BY status"
    ).fetchall()
    return {
        "rating_source": config.rating_source(db),
        "sources": list(config.SOURCES),
        "imported_participants": int(imported["n"]),
        "published_participants": len(compute.published(db)),
        "computed": {row["status"]: int(row["n"]) for row in computed},
    }


def switch(db: Connection, actor: dict[str, Any], to: str, *, by: str) -> dict[str, Any]:
    current = config.rating_source(db)
    if to == current:
        return public(db)
    config.put_rating_source(db, actor, to)
    if to == "integration":
        compute.refresh(db, by=by, publish_all=True)
        affected = len(compute.published(db))
    else:
        held = compute.published(db)
        compute.unpublish(db, held)
        db.execute("DELETE FROM trans_rating_imports WHERE id=?", (compute.IMPORT_ID,))
        affected = len(held)
    audit.record(
        db,
        actor,
        f"setting:{config.SOURCE_KEY}",
        "integration.source_switched",
        {"by": by, "rating_source": {"from": current, "to": to}, "participants": affected},
    )
    return public(db)
