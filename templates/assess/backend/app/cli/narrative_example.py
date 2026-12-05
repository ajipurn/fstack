"""Load the example (app/services/narratives/example.py): the "Operations Lead" library and
rating levels, six fictitious participants and their ratings, through the same imports as
the dashboard's uploads. Running it again changes nothing that is already there. While
integration computes the ratings (the rating source, docs/integration.md §8), the ratings
workbook isn't imported.

    uv run python -m app.cli.narrative_example
"""

import sys

from app.core.exceptions import AppError
from app.db.migrations import check_schema
from app.db.session import transaction
from app.services.integration import config
from app.services.narratives import example, library, participants, ratings

ACTOR = {"id": "cli"}
BY = "example"


def say(text: str) -> None:
    print(f"  {text}")


def main() -> None:
    check_schema()
    print("narrative example")
    try:
        sample = example.library_workbook()  # its bytes differ on every build
        with transaction() as db:
            report = library.import_workbook(
                db, ACTOR, sample, filename=example.FILES["library"], by=BY, dry_run=True
            )
            if not library.unchanged(report):
                report = library.import_workbook(
                    db, ACTOR, sample, filename=example.FILES["library"], by=BY
                )
        for line in library.describe({**report, "dry_run": False}):
            say(line)
        with transaction() as db:
            roster = participants.import_workbook(
                db, ACTOR, example.roster_workbook(), filename=example.FILES["roster"], by=BY
            )
        say(
            f"participants: {len(roster['added'])} added, {len(roster['updated'])} updated,"
            f" {roster['unchanged']} unchanged"
        )
        refs = {ref for ref, _, _ in example.PARTICIPANTS}
        with transaction() as db:
            if config.rating_source(db) == "integration":
                say("ratings: integration computes them (the rating source), so none are imported")
                return
            rated = [
                row
                for row in participants.listing(db, example.LEVEL)
                if row["ref"] in refs and row["ratings_import"]
            ]
            if rated:
                say(f"ratings: {len(rated)} example participants have theirs already")
                return
            found = ratings.import_workbook(
                db, ACTOR, example.ratings_workbook(), filename=example.FILES["ratings"], by=BY
            )
        say(f"ratings: {found['matched']} participants, {found['marks']} key action marks")
    except AppError as exc:
        sys.exit(f"narrative example failed: {exc.detail}")


if __name__ == "__main__":
    main()
