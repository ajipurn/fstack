"""Import the competency library from a workbook: the same import as Configure → Narrative
library (app/services/narratives/library.py has the sheets it reads).

    uv run python -m app.cli.narrative_library library.xlsx [--dry-run]

--dry-run checks the workbook and prints what would change, writing nothing.
"""

import argparse
import sys
from pathlib import Path

from app.core.exceptions import AppError
from app.db.migrations import check_schema
from app.db.session import transaction
from app.services.narratives import library

ACTOR = {"id": "cli"}


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Import the narrative library from a workbook.")
    parser.add_argument("workbook", type=Path, help="the library workbook (.xlsx)")
    parser.add_argument("--dry-run", action="store_true", help="check and report, write nothing")
    args = parser.parse_args(argv)
    try:
        content = args.workbook.read_bytes()
    except OSError as exc:
        parser.error(f"can't read {args.workbook}: {exc.strerror or exc}")
    check_schema()
    try:
        with transaction(write=not args.dry_run) as db:
            report = library.import_workbook(
                db, ACTOR, content, filename=args.workbook.name, by="cli", dry_run=args.dry_run
            )
    except AppError as exc:
        sys.exit(f"{args.workbook.name}: {exc.detail}")
    for line in library.describe(report):
        print(line)


if __name__ == "__main__":
    main()
