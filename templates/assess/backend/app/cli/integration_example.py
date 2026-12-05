"""Load the integration example (app/services/integration/example.py) on the narratives
example's level: three instruments, the level's weights, the rating lookup and the six
fictitious participants' instrument results, through the same services as the dashboard;
then switch the rating source to integration and print each participant's status. It loads
the narratives example first when its level or participants are missing. Running it again
changes nothing.

    uv run python -m app.cli.integration_example
"""

import sys

from app.cli import narrative_example
from app.core.exceptions import AppError
from app.db.migrations import check_schema
from app.db.session import Connection, transaction
from app.services.integration import (
    config,
    example,
    instruments,
    lookup,
    overview,
    results,
    source,
    weights,
)
from app.services.narratives import example as narratives
from app.services.narratives import library

ACTOR = {"id": "cli"}
BY = "example"
REFS = tuple(ref for ref, _, _ in narratives.PARTICIPANTS)


def say(text: str) -> None:
    print(f"  {text}")


def main() -> None:
    check_schema()
    try:
        with transaction() as db:
            ready = _narratives_loaded(db)
        if not ready:
            narrative_example.main()
        print("integration example")
        for step in (_instruments, _weights, _lookup, _results, _source):
            with transaction() as db:
                say(step(db))
        with transaction() as db:
            for person in overview.listing(db, example.LEVEL):
                if person["ref"] in REFS:
                    status = person["status"] or "no results"
                    say(" — ".join([f"{person['ref']}: {status}", *person["reasons"]]))
    except AppError as exc:
        sys.exit(f"integration example failed: {exc.detail}")


def _narratives_loaded(db: Connection) -> bool:
    """The narratives example's level and participants are there."""
    if library.catalog(db).level_of(example.LEVEL) is None:
        return False
    found = {row["ref"] for row in db.execute("SELECT ref FROM trans_participants").fetchall()}
    return set(REFS) <= found


def _instruments(db: Connection) -> str:
    """The example's instruments in place of those with their codes, the others kept."""
    before = config.instruments(db)
    mine = {i.code: i for i in example.INSTRUMENTS}
    held = {i.code for i in before}
    wanted = [mine.get(i.code, i) for i in before]
    wanted += [i for code, i in mine.items() if code not in held]
    instruments.replace(db, ACTOR, wanted, by=BY)
    after = {i.code: i for i in config.instruments(db)}
    parts = []
    if added := [code for code in mine if code not in held]:
        parts.append(f"added {', '.join(added)}")
    if changed := [i.code for i in before if i.code in mine and after[i.code] != i]:
        parts.append(f"updated {', '.join(changed)}")
    return f"instruments: {'; '.join(parts) or ', '.join(mine) + ' unchanged'}"


def _weights(db: Connection) -> str:
    current = weights.public(db, example.LEVEL)
    wanted = {
        "colour_value": example.COLOUR_VALUE,
        "neutral_band": example.NEUTRAL_BAND,
        "default": example.DEFAULT,
        "competencies": example.COMPETENCY_SETS,
        "key_actions": example.KEY_ACTION_SETS,
    }
    sets = 1 + len(example.COMPETENCY_SETS) + len(example.KEY_ACTION_SETS)
    if all(current[key] == value for key, value in wanted.items()):
        return f"weights: {current['level']} unchanged (revision {current['revision']})"
    found = weights.save(db, ACTOR, example.LEVEL, revision=current["revision"], by=BY, **wanted)
    return f"weights: {found['level']}, {sets} sets saved (revision {found['revision']})"


def _lookup(db: Connection) -> str:
    before = len(config.lookup(db))
    found = lookup.fill(db, ACTOR, wanted=example.LOOKUP_COUNTS, overwrite=False, by=BY)
    added = len(found["rows"]) - before
    counts = f"{example.LOOKUP_COUNTS[0]} to {example.LOOKUP_COUNTS[-1]} key actions"
    if not added:
        return f"rating lookup: unchanged ({len(found['rows'])} combinations)"
    return f"rating lookup: {added} combinations of {counts} added"


def _results(db: Connection) -> str:
    held = [
        person
        for person in overview.listing(db, example.LEVEL)
        if person["ref"] in REFS and person["instruments"]
    ]
    if held:
        return f"instrument results: {len(held)} example participants have theirs already"
    report = results.import_workbook(
        db, ACTOR, example.results_workbook(), filename=example.FILES["results"], by=BY
    )
    values = sum(sheet["results"] for sheet in report["sheets"])
    reasons = sum(sheet["reasons"] for sheet in report["sheets"])
    return (
        f"instrument results: {report['matched']} participants, {values} results and"
        f" {reasons} without a value"
    )


def _source(db: Connection) -> str:
    if config.rating_source(db) == "integration":
        return "rating source: integration already"
    found = source.switch(db, ACTOR, "integration", by=BY)
    return (
        "rating source: switched to integration, which now holds"
        f" {found['published_participants']} participants' ratings and marks"
    )


if __name__ == "__main__":
    main()
