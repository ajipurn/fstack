"""The rating lookup: the rating a competency gets for how many of its key actions are red,
yellow and green, for each number of key actions. It holds rating levels' scores, so the
rating levels can't drop a score it uses (narratives.levels.problems).

A combination the lookup lacks leaves the competency without a rating (`no_lookup`). Fill
adds the combinations of the given counts (the library's, by default) from the rule in
rules.suggested, and keeps the rows it has unless told to overwrite them. Every
participant with results is recomputed after a change.

Spec: docs/integration.md §4.
"""

from collections.abc import Sequence
from typing import Any

from app.core.exceptions import Unprocessable
from app.core.utils import stamp
from app.db.session import Connection
from app.services import audit
from app.services.integration import compute, config, rules
from app.services.narratives import levels
from app.services.narratives.workbook import Issues

MAX_COUNT = 20
Row = tuple[int, int, int, int, int]  # count, red, yellow, green, rating


def counts(db: Connection) -> list[int]:
    """How many key actions the library's competencies have, each count once."""
    return sorted(
        {
            row["n"]
            for row in db.execute(
                "SELECT COUNT(*) AS n FROM master_key_actions GROUP BY level, competency_code"
            ).fetchall()
        }
    )


def public(db: Connection) -> dict[str, Any]:
    rows = db.execute(
        "SELECT key_action_count, red, yellow, green, rating, updated_by, updated_at"
        " FROM master_rating_lookup ORDER BY key_action_count, red DESC, yellow DESC"
    ).fetchall()
    return {
        "rows": [dict(row) for row in rows],
        "counts": counts(db),
        "scores": sorted(levels.scores(db)),
    }


def used(db: Connection) -> set[int]:
    return {
        row["rating"]
        for row in db.execute("SELECT DISTINCT rating FROM master_rating_lookup").fetchall()
    }


def check(rows: Sequence[Row], scores: set[int]) -> list[str]:
    found = []
    seen = set()
    allowed = ", ".join(map(str, sorted(scores)))
    for count, red, yellow, green, rating in rows:
        where = f"{count} key actions, {red} red, {yellow} yellow, {green} green"
        if not 1 <= count <= MAX_COUNT:
            found.append(f"{where}: from 1 to {MAX_COUNT} key actions")
        elif min(red, yellow, green) < 0 or red + yellow + green != count:
            found.append(f"{where}: the colours add up to the key actions")
        if (count, red, yellow, green) in seen:
            found.append(f"{where}: twice")
        seen.add((count, red, yellow, green))
        if rating not in scores:
            found.append(f"{where}: {rating} isn't a rating level ({allowed or 'none set'})")
    return found


def replace(
    db: Connection, actor: dict[str, Any], rows: Sequence[Row], *, by: str
) -> dict[str, Any]:
    issues = Issues(check(rows, levels.scores(db)))
    issues.raise_any()
    before = {r[:4]: r[4] for r in _rows(db)}
    after = {r[:4]: r[4] for r in rows}
    if before != after:
        _write(db, rows, by)
        audit.record(
            db,
            actor,
            "rating_lookup",
            "integration.lookup_saved",
            {"by": by, "rows": len(rows),
             "changed": len({k for k in before.keys() | after.keys()
                             if before.get(k) != after.get(k)})},
        )  # fmt: skip
        compute.refresh(db, by=by)
    return public(db)


def fill(
    db: Connection,
    actor: dict[str, Any],
    *,
    wanted: Sequence[int] | None,
    overwrite: bool,
    by: str,
) -> dict[str, Any]:
    scores = levels.scores(db)
    if not scores:
        raise Unprocessable("Set the rating levels first: the lookup holds their scores.")
    chosen = sorted(set(wanted if wanted is not None else counts(db)))
    if not chosen:
        raise Unprocessable("Import the library first: the lookup follows its key actions.")
    if bad := [n for n in chosen if not 1 <= n <= MAX_COUNT]:
        raise Unprocessable(f"From 1 to {MAX_COUNT} key actions, not {bad[0]}.")
    current = {r[:4]: r[4] for r in _rows(db)}
    merged = dict(current)
    for count in chosen:
        for red, yellow, green in rules.combinations(count):
            key = (count, red, yellow, green)
            if overwrite or key not in merged:
                merged[key] = rules.suggested(count, red, green, scores)
    return replace(db, actor, [(*key, rating) for key, rating in sorted(merged.items())], by=by)


def _rows(db: Connection) -> list[Row]:
    return [(*key, rating) for key, rating in sorted(config.lookup(db).items())]


def _write(db: Connection, rows: Sequence[Row], by: str) -> None:
    now = stamp()
    db.execute("DELETE FROM master_rating_lookup")
    db.executemany(
        "INSERT INTO master_rating_lookup (key_action_count, red, yellow, green, rating,"
        " updated_by, updated_at) VALUES (?,?,?,?,?,?,?)",
        [(*row, by, now) for row in rows],
    )
