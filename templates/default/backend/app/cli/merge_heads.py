"""`uv run python -m app.cli.merge_heads` (in backend/) — one Alembic head again, as a new
revision needs (`uv run tasks.py revision` runs it first). After `fstack update` brought
new revisions while the project has its own, a new database then runs the project's
before fstack's new ones, as its existing databases did. fstack's features each have a
head of their own: those are joined as they are."""

import sys

from app.db.migrations import merge_heads


def main() -> None:
    try:
        revision = merge_heads()
    except RuntimeError as exc:
        sys.exit(str(exc))
    print(f"  merged into revision {revision}" if revision else "  one head: nothing to merge")


if __name__ == "__main__":
    main()
