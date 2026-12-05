"""Computing integration: each participant's results run through their level's rule, kept in
trans_integration_*, and in the `integration` rating source written to the narratives'
ratings and marks.

`refresh` runs in the transaction of whatever changed the inputs (an import, a deleted
import, the instruments, a level's weights, the lookup, the library), so what is stored is
never behind the inputs. A participant whose inputs digest (the level's parameters and
their result rows) is unchanged isn't written again. A participant without any result has
no integration rows.

Publishing replaces a participant's competency ratings and key action marks: a coloured key
action gets its mark (green `+`, yellow `/`, red `-`) with its score; a rated competency
its rating. They are held by the trans_rating_imports row `integration`. The narratives'
input digests are then recomputed (narratives.ratings.refresh), so a narrative goes stale
when what it reads changed.

Spec: docs/integration.md §7.
"""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import asdict
from typing import Any

from app.core.utils import dumps, loads, stamp
from app.db.session import Connection
from app.services.integration import config, rules
from app.services.integration.rules import Outcome, Result

BATCH = 500
IMPORT_ID = "integration"  # the trans_rating_imports row published ratings belong to
IMPORT_NAME = "Integration"


def _batches(ids: Iterable[str]) -> list[list[str]]:
    unique = list(dict.fromkeys(ids))
    return [unique[i : i + BATCH] for i in range(0, len(unique), BATCH)]


def _places(batch: Sequence[str]) -> str:
    return ",".join("?" for _ in batch)


def results(
    db: Connection, participant_ids: Sequence[str]
) -> dict[str, dict[tuple[str, str], Result]]:
    """{participant: {(instrument, target): result}}."""
    found: dict[str, dict[tuple[str, str], Result]] = {}
    for batch in _batches(participant_ids):
        for row in db.execute(
            "SELECT participant_id, instrument_code, target_code, value, colour, reason, note"
            f" FROM trans_instrument_results WHERE participant_id IN ({_places(batch)})",
            batch,
        ).fetchall():
            value = None if row["value"] is None else float(row["value"])
            found.setdefault(row["participant_id"], {})[
                (row["instrument_code"], row["target_code"])
            ] = Result(value, row["colour"], row["reason"], row["note"])
    return found


def inputs_digest(params_digest: str, found: Mapping[tuple[str, str], Result]) -> str:
    return rules.digest(
        {
            "params": params_digest,
            "results": sorted(
                [code, target, r.value, r.colour, r.reason, r.note]
                for (code, target), r in found.items()
            ),
        }
    )


def refresh(
    db: Connection,
    *,
    participant_ids: Sequence[str] | None = None,
    level: str | None = None,
    by: str = "integration",
    publish_all: bool = False,
) -> list[str]:
    """Recompute the participants (of `participant_ids`, else of `level`, else everyone).
    Returns the ids whose stored results changed. In the `integration` rating source the
    changed ones are published, or all of them with `publish_all`."""
    sql = "SELECT id, level FROM trans_participants"
    if participant_ids is not None:
        people = []
        for batch in _batches(participant_ids):
            people += db.execute(f"{sql} WHERE id IN ({_places(batch)})", batch).fetchall()
    elif level is not None:
        people = db.execute(f"{sql} WHERE level=?", (level,)).fetchall()
    else:
        people = db.execute(sql).fetchall()
    ids = [row["id"] for row in people]
    stored = _stored_digests(db, ids)
    found = results(db, ids)
    known = config.instruments(db)
    table = config.lookup(db)
    levels: dict[str, tuple[rules.Framework, rules.Params, str] | None] = {}
    outcomes: dict[str, Outcome | None] = {}
    changed = []
    now = stamp()
    for person in people:
        pid, name = person["id"], person["level"]
        if name not in levels:
            frame = config.framework(db, name)
            if frame is None:
                levels[name] = None
            else:
                params = config.params(db, name, known=known, table=table)
                levels[name] = (frame, params, rules.digest(params.snapshot(frame)))
        setup = levels[name]
        mine = found.get(pid)
        if not mine or setup is None:
            outcomes[pid] = None
            if pid in stored:
                _clear(db, [pid])
                changed.append(pid)
            continue
        frame, params, params_digest = setup
        rule = rules.RULES.get(params.rule, rules.RULES[rules.RULE])
        outcome = rule(frame, params, mine)
        outcomes[pid] = outcome
        digest = inputs_digest(params_digest, mine)
        if stored.get(pid) == digest:
            continue
        _clear(db, [pid])
        _write(db, pid, name, outcome, params_digest, digest, now)
        changed.append(pid)
    if config.rating_source(db) == "integration":
        publish(db, {pid: outcomes[pid] for pid in (ids if publish_all else changed)}, by=by)
    return changed


def _stored_digests(db: Connection, ids: Sequence[str]) -> dict[str, str]:
    found = {}
    for batch in _batches(ids):
        for row in db.execute(
            "SELECT participant_id, inputs_digest FROM trans_integration_participants"
            f" WHERE participant_id IN ({_places(batch)})",
            batch,
        ).fetchall():
            found[row["participant_id"]] = row["inputs_digest"]
    return found


def _clear(db: Connection, ids: Sequence[str]) -> None:
    for batch in _batches(ids):
        for table in (
            "trans_integration_key_actions",
            "trans_integration_competencies",
            "trans_integration_participants",
        ):
            db.execute(f"DELETE FROM {table} WHERE participant_id IN ({_places(batch)})", batch)


def _write(
    db: Connection,
    pid: str,
    level: str,
    outcome: Outcome,
    params_digest: str,
    digest: str,
    now: str,
) -> None:
    db.execute(
        "INSERT INTO trans_integration_participants (participant_id, level, status, rule,"
        " params_digest, inputs_digest, reasons, computed_at) VALUES (?,?,?,?,?,?,?,?)",
        (pid, level, outcome.status, outcome.rule, params_digest, digest,
         dumps(list(outcome.reasons)), now),
    )  # fmt: skip
    db.executemany(
        "INSERT INTO trans_integration_key_actions (participant_id, key_action_code, status,"
        " score, colour, weights_from, contributions, reasons) VALUES (?,?,?,?,?,?,?,?)",
        [
            (
                pid,
                ka.code,
                ka.status,
                ka.score,
                ka.colour,
                ka.weights_from,
                dumps([asdict(c) for c in ka.contributions]),
                dumps(
                    {
                        "waiting": list(ka.waiting),
                        "left_out": list(ka.left_out),
                        "problem": ka.problem,
                    }
                ),  # fmt: skip
            )
            for ka in outcome.key_actions
        ],
    )
    db.executemany(
        "INSERT INTO trans_integration_competencies (participant_id, competency_code, status,"
        " red, yellow, green, rating, reason) VALUES (?,?,?,?,?,?,?,?)",
        [
            (pid, c.code, c.status, c.red, c.yellow, c.green, c.rating, c.reason)
            for c in outcome.competencies
        ],
    )


# ── publishing to the narratives' ratings ────────────────────────────────────


def publish(db: Connection, outcomes: Mapping[str, Outcome | None], *, by: str) -> None:
    """Replace the participants' ratings and marks with their outcomes (none for None)."""
    if not outcomes:
        return
    from app.services.narratives import ratings  # the narratives module reads integration too

    now = stamp()
    holder = "INSERT INTO trans_rating_imports (id, source_file, source_sha256, imported_by,"
    holder += " imported_at, summary, kind) VALUES (?,?,?,?,?,?,?)"
    if (
        db.execute(
            "UPDATE trans_rating_imports SET imported_by=?, imported_at=? WHERE id=?",
            (by, now, IMPORT_ID),
        ).rowcount
        == 0
    ):
        db.execute(holder, (IMPORT_ID, IMPORT_NAME, "", by, now, dumps({}), "integration"))
    ids = list(outcomes)
    unpublish(db, ids, refresh_digests=False)
    db.executemany(
        "INSERT INTO trans_key_action_marks (participant_id, key_action_code, mark, score,"
        " import_id) VALUES (?,?,?,?,?)",
        [
            (pid, ka.code, ka.mark, ka.score, IMPORT_ID)
            for pid, outcome in outcomes.items()
            if outcome is not None
            for ka in outcome.key_actions
            if ka.mark is not None
        ],
    )
    db.executemany(
        "INSERT INTO trans_competency_ratings (participant_id, competency_code, rating, note,"
        " import_id) VALUES (?,?,?,?,?)",
        [
            (pid, c.code, c.rating, None, IMPORT_ID)
            for pid, outcome in outcomes.items()
            if outcome is not None
            for c in outcome.competencies
            if c.rating is not None
        ],
    )
    ratings.refresh(db, ids, now)


def unpublish(
    db: Connection, participant_ids: Sequence[str], *, refresh_digests: bool = True
) -> None:
    """Delete the participants' ratings and marks, whatever import holds them."""
    for batch in _batches(participant_ids):
        for table in ("trans_competency_ratings", "trans_key_action_marks"):
            db.execute(f"DELETE FROM {table} WHERE participant_id IN ({_places(batch)})", batch)
    if refresh_digests:
        from app.services.narratives import ratings

        ratings.refresh(db, list(participant_ids))


def published(db: Connection) -> list[str]:
    """The participants holding ratings or marks under the integration row."""
    return [
        row["participant_id"]
        for row in db.execute(
            "SELECT participant_id FROM trans_competency_ratings WHERE import_id=?"
            " UNION SELECT participant_id FROM trans_key_action_marks WHERE import_id=?",
            (IMPORT_ID, IMPORT_ID),
        ).fetchall()
    ]


def state(db: Connection, participant_ids: Sequence[str]) -> dict[str, dict[str, Any]]:
    """{participant: {status, reasons}} of those with integration results."""
    found = {}
    for batch in _batches(participant_ids):
        for row in db.execute(
            "SELECT participant_id, status, reasons FROM trans_integration_participants"
            f" WHERE participant_id IN ({_places(batch)})",
            batch,
        ).fetchall():
            found[row["participant_id"]] = {
                "status": row["status"],
                "reasons": loads(row["reasons"], []),
            }
    return found
