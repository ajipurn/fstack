"""`uv run python -m app.cli.merge_heads` (in backend/) — after `fstack update` brought new
revisions while the project has its own: one Alembic head again, and a new database runs
the project's revisions before fstack's new ones, as its existing databases did."""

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
