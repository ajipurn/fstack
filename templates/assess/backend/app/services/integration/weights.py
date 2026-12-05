"""A level's parameters: the colour value, the neutral band, and its weight sets (the default
set, and custom sets for competencies and key actions), saved together from Configure →
Weights.

A set gives each instrument a weight per mille; it sums to 1000 (100.0%). An instrument it
leaves out, or gives 0, doesn't assess the key actions that use the set. A key action uses
its own set, else its competency's, else the default set. A save replaces every set of the
level, and names the revision it was made from: an older one is a 409 (someone saved in
between). A save that changes nothing writes nothing. Every participant of the level is
recomputed after a save.

Spec: docs/integration.md §3.
"""

from collections.abc import Mapping
from typing import Any

from app.core.exceptions import Conflict, NotFound
from app.core.utils import stamp
from app.db.session import Connection
from app.services import audit
from app.services.integration import compute, config
from app.services.narratives import library
from app.services.narratives.workbook import Issues

TOTAL = 1000


def _level(db: Connection, level: str) -> str:
    found = library.catalog(db).level_of(level)
    if found is None:
        raise NotFound(f"Level {level} has no library.")
    return found


def public(db: Connection, level: str) -> dict[str, Any]:
    """The level's parameters, sets and framework (competencies with their key actions)."""
    level = _level(db, level)
    settings = config.level_settings(db, level)
    sets = config.weights(db, level)
    lib = library.load(db, level)
    assert lib is not None
    return {
        "level": level,
        **settings,
        "instruments": [
            {
                "code": i.code,
                "name": i.name,
                "scope": i.scope,
                "kind": i.kind,
                "required": i.required,
            }
            for i in config.instruments(db)
        ],  # fmt: skip
        "default": sets.get(("default", "")),
        "competencies": {code: w for (scope, code), w in sets.items() if scope == "competency"},
        "key_actions": {code: w for (scope, code), w in sets.items() if scope == "key_action"},
        "framework": [
            {
                "code": c.code,
                "name": c.name,
                "key_actions": [
                    {"code": a.code, "name": a.name}
                    for a in lib.key_actions
                    if a.competency == c.code
                ],
            }
            for c in lib.competencies
        ],
    }


def check_set(where: str, found: Mapping[str, int], known: set[str]) -> list[str]:
    problems = []
    if unknown := sorted(set(found) - known):
        problems.append(f"{where}: no instrument {', '.join(unknown)}")
    if any(not 0 <= w <= TOTAL for w in found.values()):
        problems.append(f"{where}: a weight is from 0 to 100%")
    elif sum(found.values()) != TOTAL:
        problems.append(f"{where}: the weights add up to {sum(found.values()) / 10:g}%, not 100%")
    return problems


def save(
    db: Connection,
    actor: dict[str, Any],
    level: str,
    *,
    revision: int,
    colour_value: float,
    neutral_band: float,
    default: Mapping[str, int] | None,
    competencies: Mapping[str, Mapping[str, int]],
    key_actions: Mapping[str, Mapping[str, int]],
    by: str,
) -> dict[str, Any]:
    level = _level(db, level)
    current = config.level_settings(db, level)
    if current["revision"] != revision:
        raise Conflict(
            f"Someone saved level {level}'s weights since you loaded them (by"
            f" {current['updated_by']}): reload to see their change."
        )
    catalog = library.catalog(db)
    known = {i.code for i in config.instruments(db)}
    issues = Issues()
    if default is not None:
        issues.found += check_set("The default set", default, known)
    for kind, sets, codes in (
        ("competency", competencies, set(catalog.competencies[level])),
        ("key action", key_actions, set(catalog.key_actions[level])),
    ):
        for code, found in sets.items():
            if code not in codes:
                issues.add(f"Level {level} has no {kind} {code}")
            else:
                issues.found += check_set(f"{code}'s set", found, known)
    if not 0 <= neutral_band < colour_value:
        issues.add("The neutral band is from 0 up to the colour value")
    issues.raise_any()

    before = public(db, level)
    wanted = {
        "colour_value": colour_value,
        "neutral_band": neutral_band,
        "default": dict(default) if default is not None else None,
        "competencies": {code: dict(found) for code, found in competencies.items()},
        "key_actions": {code: dict(found) for code, found in key_actions.items()},
    }
    if all(before[key] == value for key, value in wanted.items()):
        return before  # nothing to save: no new revision, no audit row
    db.execute("DELETE FROM master_integration_weights WHERE level=?", (level,))
    rows = [("default", "", default)] if default is not None else []
    rows += [("competency", code, found) for code, found in competencies.items()]
    rows += [("key_action", code, found) for code, found in key_actions.items()]
    db.executemany(
        "INSERT INTO master_integration_weights (level, scope, code, instrument_code, weight)"
        " VALUES (?,?,?,?,?)",
        [(level, scope, code, k, w) for scope, code, found in rows for k, w in found.items()],
    )
    now = stamp()
    values = (current["rule"], colour_value, neutral_band, by, now, level)
    if revision == 0:
        db.execute(
            "INSERT INTO master_integration_settings (rule, colour_value, neutral_band,"
            " updated_by, updated_at, level, revision) VALUES (?,?,?,?,?,?,1)",
            values,
        )
    else:
        db.execute(
            "UPDATE master_integration_settings SET rule=?, colour_value=?, neutral_band=?,"
            " updated_by=?, updated_at=?, revision=revision+1 WHERE level=?",
            values,
        )
    after = public(db, level)
    audit.record(
        db,
        actor,
        f"integration_level:{level}",
        "integration.weights_saved",
        {
            "by": by,
            "revision": after["revision"],
            **{
                key: {"from": before[key], "to": after[key]}
                for key in (
                    "colour_value",
                    "neutral_band",
                    "default",
                    "competencies",
                    "key_actions",
                )
                if before[key] != after[key]
            },
        },
    )
    compute.refresh(db, level=level, by=by)
    return after
