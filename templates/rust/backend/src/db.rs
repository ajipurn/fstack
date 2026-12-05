use std::sync::LazyLock;

use sqlx::migrate::{MigrateDatabase, MigrateError, Migrator};
use sqlx::mysql::{MySql, MySqlConnection, MySqlPool, MySqlPoolOptions};

pub static MIGRATOR: LazyLock<Migrator> = LazyLock::new(|| {
    let mut migrator = sqlx::migrate!("./migrations");
    // Where sqlx records the applied migrations: framework machinery, so a sys_ table (sqlx's default
    // is _sqlx_migrations).
    migrator.dangerous_set_table_name("sys_migrations");
    migrator
});

pub async fn connect(url: &str) -> sqlx::Result<MySqlPool> {
    MySqlPoolOptions::new().max_connections(10).connect(url).await
}

/// `migrate`: create the database if it is missing (the user needs the right to), then
/// apply the migrations it hasn't had.
pub async fn migrate(url: &str) -> anyhow::Result<()> {
    if !MySql::database_exists(url).await? {
        MySql::create_database(url).await?;
        tracing::info!("created the database");
    }
    let pool = connect(url).await?;
    adopt_legacy_history(&pool).await?;
    // sqlx's own advice for an unfinished migration names `_sqlx_migrations`.
    MIGRATOR.run(&pool).await.map_err(|error| match error {
        MigrateError::ExecuteMigration(error, version) => anyhow::Error::new(error).context(stopped_partway(version)),
        MigrateError::Dirty(version) => anyhow::anyhow!(stopped_partway(version)),
        other => other.into(),
    })?;
    pool.close().await;
    Ok(())
}

/// MySQL commits each schema change on its own, so a migration that fails keeps what its
/// earlier statements did, and sqlx leaves it marked unfinished (`success = 0`).
fn stopped_partway(version: i64) -> String {
    format!(
        "migration {version} stopped partway, and MySQL keeps any schema change made before the \
         failing statement. Fix the cause, then run what's left of the migration by hand and mark it \
         done with `UPDATE sys_migrations SET success = 1 WHERE version = {version}`, or, if nothing \
         of it was applied, `DELETE FROM sys_migrations WHERE version = {version}` and migrate again"
    )
}

/// Projects from before the master_/trans_/sys_ table names recorded their migrations in
/// `_sqlx_migrations`: move that table to sys_migrations, so none is applied twice. Only
/// when it records this project's first migration, though: another app's
/// `_sqlx_migrations` in a shared database stays where it is.
async fn adopt_legacy_history(pool: &MySqlPool) -> sqlx::Result<()> {
    // One process at a time, as sqlx locks the database while it migrates.
    let mut conn = pool.acquire().await?;
    sqlx::query("SELECT GET_LOCK(CONCAT('sys_migrations ', CRC32(DATABASE())), -1)")
        .execute(&mut *conn)
        .await?;
    let adopted = rename_legacy_history(&mut conn).await;
    sqlx::query("SELECT RELEASE_LOCK(CONCAT('sys_migrations ', CRC32(DATABASE())))")
        .execute(&mut *conn)
        .await?;
    adopted
}

async fn rename_legacy_history(conn: &mut MySqlConnection) -> sqlx::Result<()> {
    if !table_exists(conn, "_sqlx_migrations").await? || table_exists(conn, "sys_migrations").await? {
        return Ok(());
    }
    let Some(first) = MIGRATOR.iter().next() else {
        return Ok(());
    };
    let checksum: Option<Vec<u8>> = sqlx::query_scalar("SELECT checksum FROM _sqlx_migrations WHERE version = ?")
        .bind(first.version)
        .fetch_optional(&mut *conn)
        .await?;
    if checksum.as_deref() != Some(&*first.checksum) {
        return Ok(());
    }
    sqlx::query("RENAME TABLE _sqlx_migrations TO sys_migrations")
        .execute(&mut *conn)
        .await?;
    tracing::info!("moved the migration history from _sqlx_migrations to sys_migrations");
    Ok(())
}

async fn table_exists(conn: &mut MySqlConnection, name: &str) -> sqlx::Result<bool> {
    let found: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?",
    )
    .bind(name)
    .fetch_one(conn)
    .await?;
    Ok(found > 0)
}

pub fn new_id() -> String {
    uuid::Uuid::now_v7().to_string()
}
