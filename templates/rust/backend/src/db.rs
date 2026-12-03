use sqlx::migrate::{MigrateDatabase, Migrator};
use sqlx::mysql::{MySql, MySqlPool, MySqlPoolOptions};

pub static MIGRATOR: Migrator = sqlx::migrate!("./migrations");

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
    MIGRATOR.run(&pool).await?;
    pool.close().await;
    Ok(())
}

pub fn new_id() -> String {
    uuid::Uuid::now_v7().to_string()
}
