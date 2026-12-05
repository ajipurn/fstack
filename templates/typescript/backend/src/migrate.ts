// `make migrate` (`bun run db:migrate`): create the database if it's missing, then apply
// the migrations in ../drizzle. `make seed` runs the same first.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { getTableName, is, sql } from "drizzle-orm";
import { readMigrationFiles, type MigrationMeta } from "drizzle-orm/migrator";
import { MySqlTable } from "drizzle-orm/mysql-core";
import type { Connection, RowDataPacket } from "mysql2/promise";
import { readDatabaseUrl } from "./config";
import { connectMySQL, ensureDatabase, type Database } from "./db";
import * as schema from "./schema";

const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));

/** Where the applied migrations are recorded: the framework's own machinery, so a sys_ table. */
export const HISTORY = "sys_migrations";
/** The history's name until 0002_table_names, which renames it together with the tables. */
const LEGACY_HISTORY = "fstack_ts_migrations";
/** The tables this project defines (drizzle.config.ts's tablesFilter lists the same). */
const TABLES = Object.values(schema).filter((value) => is(value, MySqlTable)).map((table) => getTableName(table));
/** A table a migration makes, as drizzle-kit writes it. */
const CREATES = /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?`([^`]+)`/gi;
// MySQL's "access denied" errors: ER_DBACCESS_DENIED_ERROR, ER_TABLEACCESS_DENIED_ERROR and
// ER_PROCACCESS_DENIED_ERROR (a stored procedure without the ROUTINE privileges).
const DENIED = new Set([1044, 1142, 1370]);

type JournalEntry = { idx: number; when: number; tag: string };

function readJournal(folder = MIGRATIONS) {
  return JSON.parse(readFileSync(join(folder, "meta", "_journal.json"), "utf8")) as { entries: JournalEntry[] };
}

/** Apply pending migrations. Returns the database's name if this call created it. */
export async function migrateDatabase(url: string) {
  const created = await ensureDatabase(url) ? decodeURIComponent(new URL(url).pathname.slice(1)) : null;
  const connection = await connectMySQL(url);
  try {
    await applyMigrations(connection);
  } finally {
    await connection.end();
  }
  return created;
}

/**
 * Apply every migration in the journal that the database hasn't had, in journal order.
 * Drizzle's own migrator runs only the migrations newer (`when`) than the last one applied,
 * so one that `fstack update` lists after a project's own newer migrations would never run
 * on an existing database. Here a migration counts as applied when the history records its
 * `when`, in the same table and rows drizzle writes (`hash`, `created_at`).
 */
export async function applyMigrations(connection: Connection, folder = MIGRATIONS) {
  const tags = new Map(readJournal(folder).entries.map((entry) => [entry.when, entry.tag]));
  const migrations = readMigrationFiles({ migrationsFolder: folder });
  // One migrator at a time per database (the Rust template's legacy-history step takes the same lock).
  const [[{ locked }]] = await connection.query<RowDataPacket[]>(
    "SELECT GET_LOCK(CONCAT('sys_migrations ', CRC32(DATABASE())), 600) AS locked",
  );
  if (locked !== 1) throw new Error("Another migration has been running on this database for 10 minutes: try again later.");
  try {
    const history = await historyTable(connection) ?? await startHistory(connection, migrations);
    const applied = await appliedMigrations(connection, history);
    for (const migration of migrations) {
      if (applied.has(migration.folderMillis)) continue;
      const tag = tags.get(migration.folderMillis) ?? String(migration.folderMillis);
      let current = "";
      await connection.beginTransaction(); // only DML is transactional: MySQL commits DDL at once
      try {
        for (const statement of migration.sql) {
          current = statement;
          if (statement.trim()) await connection.query(statement);
        }
        // Looked up again: 0002_table_names moves the history from fstack_ts_migrations.
        await connection.query("INSERT INTO ?? (`hash`, `created_at`) VALUES (?, ?)", [
          await historyTable(connection) ?? HISTORY, migration.hash, migration.folderMillis,
        ]);
        await connection.commit();
      } catch (error) {
        await connection.rollback().catch(() => undefined);
        const message = error instanceof Error ? error.message : String(error);
        if ((error as { sqlState?: string }).sqlState === "45000") {
          throw new Error(`Migration ${tag} stopped: ${message}`, { cause: error }); // the migration's own check
        }
        if (DENIED.has(Number((error as { errno?: number }).errno)) && /\bPROCEDURE\b/i.test(current)) {
          throw new Error(
            `Migration ${tag} failed: ${message}\n` +
              "It runs as a stored procedure, which needs the CREATE ROUTINE and ALTER ROUTINE privileges on " +
              "this database (root has them). Grant them to the user in APP_DATABASE_URL, or migrate as root, " +
              "then run `make migrate` again.",
            { cause: error },
          );
        }
        throw new Error(
          `Migration ${tag} failed: ${message}\n` +
            "MySQL keeps the schema changes a migration made before it failed. Fix the cause and run " +
            "`make migrate` again; for a migration of your own, first undo or finish its earlier statements by hand.",
          { cause: error },
        );
      }
    }
  } finally {
    await connection.query("SELECT RELEASE_LOCK(CONCAT('sys_migrations ', CRC32(DATABASE())))");
  }
}

/** The table that records this database's migrations; null before its first migration. */
async function historyTable(connection: Connection) {
  const [rows] = await connection.query<RowDataPacket[]>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name IN (?, ?)",
    [HISTORY, LEGACY_HISTORY],
  );
  const present = new Set(rows.map((row) => String(row.name)));
  if (present.has(LEGACY_HISTORY)) {
    if (present.has(HISTORY)) {
      throw new Error(
        `This database has both ${LEGACY_HISTORY} (this project's migration history from before ` +
          `0002_table_names) and ${HISTORY}. If ${HISTORY} is another app's, give this project a database ` +
          `of its own. If an older build ran \`migrate\` after the upgrade, it made ${LEGACY_HISTORY} and ` +
          "empty fstack_ts_* tables again: check they hold nothing, drop them, then migrate. Nothing was changed.",
      );
    }
    return LEGACY_HISTORY; // a database from before 0002_table_names
  }
  return present.has(HISTORY) ? HISTORY : null;
}

/**
 * A database this project hasn't migrated yet: refuse it while it has a table the migrations
 * would make (another app's, in a shared database), before anything is made, then start the
 * history.
 */
async function startHistory(connection: Connection, migrations: MigrationMeta[]) {
  const made = new Set<string>(TABLES);
  for (const statement of migrations.flatMap((migration) => migration.sql)) {
    for (const [, name] of statement.matchAll(CREATES)) made.add(name);
  }
  const [taken] = await connection.query<RowDataPacket[]>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name IN (?) ORDER BY 1",
    [[...made]],
  );
  if (taken.length) {
    throw new Error(
      `This database already has ${taken.map((row) => String(row.name)).join(", ")}, which this project's ` +
        "migrations would make (another app's?). Nothing was changed: give this project a database of its own.",
    );
  }
  // drizzle's own layout, so its tools read the history too
  await connection.query(`CREATE TABLE IF NOT EXISTS ${HISTORY} (id serial primary key, hash text not null, created_at bigint)`);
  return HISTORY;
}

async function appliedMigrations(connection: Connection, table: string) {
  try {
    const [rows] = await connection.query<RowDataPacket[]>("SELECT created_at FROM ??", [table]);
    return new Set(rows.map((row) => Number(row.created_at)));
  } catch (error) {
    throw new Error(`${table} isn't drizzle's migration history (another app's?): give this project a database of its own.`, {
      cause: error,
    });
  }
}

/** Refuse to work on a database whose migrations are missing or pending. */
export async function checkSchema(db: Database, folder = MIGRATIONS) {
  const journal = readJournal(folder);
  let applied = new Set<number>();
  try {
    const [found] = await db.execute(sql`select table_name as name from information_schema.tables
      where table_schema = database() and table_name in (${HISTORY}, ${LEGACY_HISTORY})`);
    const present = new Set((found as unknown as { name: string }[]).map((row) => row.name));
    if (present.has(HISTORY) && !present.has(LEGACY_HISTORY)) {
      const [rows] = await db.execute(sql`select created_at from ${sql.identifier(HISTORY)}`);
      applied = new Set((rows as unknown as { created_at: number | string }[]).map((row) => Number(row.created_at)));
    }
  } catch {
    applied = new Set(); // no readable history yet
  }
  if (journal.entries.some((entry) => !applied.has(entry.when))) {
    throw new Error("Database migrations are pending. Run `make migrate` (or `bun run db:migrate`).");
  }
}

if (import.meta.main) {
  const created = await migrateDatabase(readDatabaseUrl());
  if (created) console.log(`Created the database ${created}.`);
  console.log("MySQL migrations applied.");
}
