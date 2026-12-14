from alembic import context
from sqlalchemy import text

from app.db.migrations import VERSION_TABLE, ensure_database, refuse_merged
from app.db.session import database_url, engine_for
from app.db.tables import metadata

config = context.config
url = config.attributes.get("database_url") or database_url()


def include_name(name: str | None, type_: str, parent_names: dict) -> bool:
    """Autogenerate only sees the tables tables.py defines, by exact name: another app's
    tables in the same database are never dropped or altered, even ones that start with
    master_, trans_ or sys_. A table taken out of tables.py isn't dropped either; write
    `op.drop_table` in the revision yourself."""
    return type_ != "table" or name in metadata.tables


options = {
    "target_metadata": metadata,
    "version_table": VERSION_TABLE,
    "include_name": include_name,
}

if context.is_offline_mode():
    context.configure(url=url, literal_binds=True, **options)
    with context.begin_transaction():
        context.run_migrations()
else:
    ensure_database(url)
    with engine_for(url).connect() as connection:
        mysql = connection.dialect.name == "mysql"
        if mysql:
            version = connection.dialect.server_version_info or (0,)
            if connection.dialect.is_mariadb or version < (8, 0, 16):
                raise RuntimeError("MySQL 8.0.16+ is required (generated columns, CHECK).")
            # Two deploys migrating at once would race; serialise on a named lock.
            locked = connection.execute(
                text("SELECT GET_LOCK(CONCAT(DATABASE(), '-alembic'), 30)")
            ).scalar()
            connection.commit()
            if locked != 1:
                raise RuntimeError("Another migration is running. Retry later.")
        try:
            refuse_merged(connection)  # a revision merged into 0013: stop, nothing changed
            context.configure(connection=connection, compare_type=True, **options)
            with context.begin_transaction():
                context.run_migrations()
            connection.commit()
        finally:
            if mysql:
                connection.execute(text("SELECT RELEASE_LOCK(CONCAT(DATABASE(), '-alembic'))"))
                connection.commit()
