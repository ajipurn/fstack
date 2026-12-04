// `make migrate` (`bun run db:migrate`): create the database if it's missing, then apply
// the migrations in ../drizzle. `make seed` runs the same first.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { readDatabaseUrl } from "./config";
import { connectMySQL, ensureDatabase, type Database } from "./db";

const MIGRATIONS = new URL("../drizzle", import.meta.url);

/** Apply pending migrations. Returns the database's name if this call created it. */
export async function migrateDatabase(url: string) {
  const created = await ensureDatabase(url) ? decodeURIComponent(new URL(url).pathname.slice(1)) : null;
  const connection = await connectMySQL(url);
  try {
    await migrate(drizzle(connection), {
      migrationsFolder: fileURLToPath(MIGRATIONS),
      migrationsTable: "fstack_ts_migrations",
    });
  } finally {
    await connection.end();
  }
  return created;
}

/** Refuse to work on a database whose migrations are missing or pending. */
export async function checkSchema(db: Database) {
  const journal = JSON.parse(readFileSync(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8")) as {
    entries: unknown[];
  };
  let applied = 0;
  try {
    const [rows] = await db.execute(sql`select count(*) as n from fstack_ts_migrations`);
    applied = Number((rows as unknown as { n: number }[])[0]?.n ?? 0);
  } catch {
    applied = 0; // no migrations table yet
  }
  if (applied < journal.entries.length) {
    throw new Error("Database migrations are pending. Run `make migrate` (or `bun run db:migrate`).");
  }
}

if (import.meta.main) {
  const created = await migrateDatabase(readDatabaseUrl());
  if (created) console.log(`Created the database ${created}.`);
  console.log("MySQL migrations applied.");
}
