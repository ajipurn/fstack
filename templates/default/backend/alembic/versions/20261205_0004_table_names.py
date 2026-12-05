"""Tables are named by what they hold instead of one fstack_ prefix: master_ for data
people maintain, trans_ for records the app produces as it works, sys_ for the
framework's own machinery.

Rows, indexes and the foreign key's target move with the tables (MySQL: one atomic
RENAME TABLE). On MySQL, CHECK and foreign key names carry the table's name and can't be
renamed, so each one is dropped and added back, with the definition the database already
has, under the name tables.py now gives it: one ALTER TABLE per table, so a table is never
without them. MySQL does that by copying the table (trans_llm_calls with its payloads,
trans_jobs, master_providers, master_prompt_versions), which blocks writes to it
meanwhile. A database from before 0.4.0 (see app.db.migrations.adopt_unprefixed) still
has them in their bare-name form, ck_jobs_…; those are renamed too. MySQL can't roll DDL
back, so every step skips what is already done: running it again after a failure
finishes the job. SQLite (tests) renames the tables only: its constraint names are per
table. It reads the constraints from the database, so it can't be written out offline
(--sql).

The revision itself stays in sys_alembic_version either way: app.db.migrations moves it
there before any revision runs.

Revision ID: 0004
Revises: 0003
Create Date: 2026-12-05
"""

from collections.abc import Callable, Sequence

import sqlalchemy as sa
from alembic import context, op

revision: str = "0004"
down_revision: str | Sequence[str] | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

LEGACY_PREFIX = "fstack_"
# Name up to revision 0003 → name from this one.
RENAMES = {
    "fstack_providers": "master_providers",
    "fstack_prompts": "master_prompts",
    "fstack_prompt_versions": "master_prompt_versions",
    "fstack_model_prices": "master_model_prices",
    "fstack_llm_calls": "trans_llm_calls",
    "fstack_jobs": "trans_jobs",
    "fstack_sessions": "sys_sessions",
    "fstack_login_attempts": "sys_login_attempts",
    "fstack_settings": "sys_settings",
    "fstack_audit_events": "sys_audit_events",
    "fstack_worker_heartbeats": "sys_worker_heartbeats",
}


def upgrade() -> None:
    _rename(RENAMES, unprefixed=True)


def downgrade() -> None:
    _rename({new: old for old, new in RENAMES.items()}, unprefixed=False)


def _rename(renames: dict[str, str], unprefixed: bool) -> None:
    if context.is_offline_mode():
        raise RuntimeError(
            "Revision 0004 reads the constraints it renames from the database:"
            " run it online (`uv run tasks.py migrate`), not with --sql."
        )
    bind = op.get_bind()
    present = set(sa.inspect(bind).get_table_names())
    pending = [(a, b) for a, b in renames.items() if a in present or b not in present]
    if bind.dialect.name != "mysql":
        for old, new in pending:
            op.rename_table(old, new)
        return
    quote = bind.dialect.identifier_preparer.quote
    if pending:
        op.execute("RENAME TABLE " + ", ".join(f"{quote(a)} TO {quote(b)}" for a, b in pending))

    # The names a table had before; its CHECK and foreign key names were made from them.
    former = {new: old for old, new in renames.items()}
    forms: list[Callable[[str], str]] = [lambda table: former.get(table, table)]
    if unprefixed:
        forms.append(
            lambda table: former[table].removeprefix(LEGACY_PREFIX) if table in former else table
        )
    inspector = sa.inspect(bind)  # a new one: the first cached the old table names
    for table in renames.values():
        swaps = []
        for check in inspector.get_check_constraints(table):
            for form in forms:
                start = f"ck_{form(table)}_"
                if check["name"] and check["name"].startswith(start):
                    name = f"ck_{table}_{check['name'].removeprefix(start)}"
                    swaps.append(
                        f"DROP CHECK {quote(check['name'])},"
                        f" ADD CONSTRAINT {quote(name)} CHECK ({check['sqltext']})"
                    )
                    break
        for key in inspector.get_foreign_keys(table):
            column, target = key["constrained_columns"][0], key["referred_table"]
            if key["name"] not in {f"fk_{form(table)}_{column}_{form(target)}" for form in forms}:
                continue
            columns = ", ".join(map(quote, key["constrained_columns"]))
            referred = ", ".join(map(quote, key["referred_columns"]))
            actions = "".join(
                f" ON {word} {key['options'][option]}"
                for option, word in (("ondelete", "DELETE"), ("onupdate", "UPDATE"))
                if key["options"].get(option)
            )
            swaps.append(
                f"DROP FOREIGN KEY {quote(key['name'])},"
                f" ADD CONSTRAINT {quote(f'fk_{table}_{column}_{target}')}"
                f" FOREIGN KEY ({columns}) REFERENCES {quote(target)} ({referred}){actions}"
            )
        if swaps:  # one statement: a rerun after a failure finds the table all old or all new
            # text() would read a colon as a bind parameter
            sql = f"ALTER TABLE {quote(table)} " + ", ".join(swaps)
            op.execute(sa.text(sql.replace(":", "\\:")))
