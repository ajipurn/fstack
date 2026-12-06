// Upgrading a database made before 0002_table_names: its tables, keys, rows and history move
// to the master_/trans_/sys_ names. Needs TEST_DATABASE_URL, like the other MySQL tests.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import type { Connection, RowDataPacket } from "mysql2/promise";
import { connectMySQL, ensureDatabase, openDatabase } from "../src/db";
import { applyMigrations, checkSchema } from "../src/migrate";

const databaseUrl = process.env.TEST_DATABASE_URL;
const MIGRATIONS = fileURLToPath(new URL("../drizzle", import.meta.url));
const JOURNAL = JSON.parse(readFileSync(join(MIGRATIONS, "meta", "_journal.json"), "utf8")) as {
  entries: { idx: number; when: number; tag: string }[];
};
// fstack's own migrations: a project's are left out, so these tests don't depend on them.
const TEMPLATE = ["0000_initial", "0001_configure_prompts_jobs", "0002_table_names"];
const WHEN = TEMPLATE.map((tag) => JOURNAL.entries.find((entry) => entry.tag === tag)!.when);
const RENAME = JOURNAL.entries.find((entry) => entry.tag === "0002_table_names")!;

const RENAMED = {
  fstack_ts_providers: "master_providers",
  fstack_ts_prompts: "master_prompts",
  fstack_ts_prompt_versions: "master_prompt_versions",
  fstack_ts_model_prices: "master_model_prices",
  fstack_ts_llm_calls: "trans_llm_calls",
  fstack_ts_jobs: "trans_jobs",
  fstack_ts_sessions: "sys_sessions",
  fstack_ts_login_attempts: "sys_login_attempts",
  fstack_ts_settings: "sys_settings",
  fstack_ts_audit_events: "sys_audit_events",
  fstack_ts_worker_heartbeats: "sys_worker_heartbeats",
};
const KEYS = [
  ["master_providers", "master_providers_name"],
  ["master_model_prices", "master_model_prices_model"],
  ["master_prompt_versions", "master_prompt_versions_number"],
  ["master_prompt_versions", "master_prompt_versions_draft"],
  ["trans_llm_calls", "trans_calls_created"],
  ["trans_llm_calls", "trans_calls_prompt"],
  ["trans_llm_calls", "trans_calls_model"],
  ["trans_jobs", "trans_jobs_status"],
  ["trans_jobs", "trans_jobs_lease"],
  ["sys_sessions", "sys_sessions_expiry"],
  ["sys_audit_events", "sys_audit_entity"],
];

// A row for every table, as 0.6.0 named them.
const NOW = "2026-12-01T00:00:00.000Z";
const ROWS = [
  "INSERT INTO fstack_ts_sessions (id, expires_at) VALUES (REPEAT('s', 64), '2026-12-31T00:00:00.000Z')",
  "INSERT INTO fstack_ts_login_attempts (`window`, failures) VALUES ('2026-12-01T00:00', 2)",
  `INSERT INTO fstack_ts_providers (id, name, kind, models, encrypted_secret, created_at, updated_at)
    VALUES ('p1', 'OpenAI', 'openai', '["gpt-test"]', 'secret', '${NOW}', '${NOW}')`,
  `INSERT INTO fstack_ts_model_prices (catalog_id, model_id, input, updated_at) VALUES ('openai', 'gpt-test', 1.5, '${NOW}')`,
  `INSERT INTO fstack_ts_prompts (\`key\`, name, created_at, updated_at) VALUES ('summarize', 'Summarize', '${NOW}', '${NOW}')`,
  `INSERT INTO fstack_ts_prompt_versions (id, prompt_key, version, status, \`system\`, user_template, variables, digest, created_at)
    VALUES ('v1', 'summarize', 1, 'published', 'Summarize.', '{{text}}', '["text"]', REPEAT('d', 64), '${NOW}')`,
  `INSERT INTO fstack_ts_llm_calls (id, provider_name, provider_kind, model, prompt_key, status, input_tokens, output_tokens,
    cache_read_tokens, cache_write_tokens, latency_ms, source, created_at)
    VALUES ('c1', 'OpenAI', 'openai', 'gpt-test', 'summarize', 'ok', 10, 5, 0, 0, 120, 'api', '${NOW}')`,
  `INSERT INTO fstack_ts_jobs (id, kind, payload, status, created_at) VALUES ('j1', 'llm.run', '{}', 'queued', '${NOW}')`,
  `INSERT INTO fstack_ts_worker_heartbeats (id, host, last_seen, started_at) VALUES ('w1', 'host', 1, '${NOW}')`,
  `INSERT INTO fstack_ts_settings (\`key\`, value, updated_at) VALUES ('nav', '"top"', '${NOW}')`,
  `INSERT INTO fstack_ts_audit_events (id, entity_id, action, detail, created_at) VALUES ('a1', 'summarize', 'prompt.created', '{}', '${NOW}')`,
];

// A project's own migration, made after 0.6.0 (so newer than 0002_table_names) on the old names.
const OWN = {
  tag: "0002_widgets",
  when: RENAME.when + 60_000,
  sql: "CREATE TABLE `fstack_ts_widgets` (`id` char(36) NOT NULL, `prompt_key` varchar(80) NOT NULL, " +
    "CONSTRAINT `fstack_ts_widgets_id` PRIMARY KEY(`id`));--> statement-breakpoint\n" +
    "ALTER TABLE `fstack_ts_widgets` ADD CONSTRAINT `fstack_ts_widgets_prompt` FOREIGN KEY (`prompt_key`) " +
    "REFERENCES `fstack_ts_prompts`(`key`) ON DELETE no action ON UPDATE no action;",
};

let admin: Connection | undefined;
const made: string[] = [];
const folders: string[] = [];
beforeAll(async () => {
  if (!databaseUrl) return;
  const url = new URL(databaseUrl);
  url.pathname = "/";
  admin = await connectMySQL(url.href);
});
afterAll(async () => {
  for (const name of made) await admin?.query("DROP DATABASE IF EXISTS ??", [name]);
  await admin?.end();
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

/** The migrations folder with only the journal entries `tags` lists (`own` adds a project's). */
function folderWith(tags: string[], own = false) {
  const folder = mkdtempSync(join(tmpdir(), "fstack-migrations-"));
  folders.push(folder);
  cpSync(MIGRATIONS, folder, { recursive: true });
  const entries = [];
  for (const tag of tags) {
    if (tag === OWN.tag && own) {
      writeFileSync(join(folder, `${OWN.tag}.sql`), OWN.sql);
      entries.push({ idx: entries.length, version: "5", when: OWN.when, tag: OWN.tag, breakpoints: true });
    } else {
      entries.push({ ...JOURNAL.entries.find((entry) => entry.tag === tag)!, idx: entries.length });
    }
  }
  writeFileSync(join(folder, "meta", "_journal.json"), JSON.stringify({ ...JOURNAL, entries }, null, 2));
  return folder;
}

/** A new database, connected to. */
async function database() {
  const url = new URL(databaseUrl!);
  url.pathname = "/fstack_test_" + randomUUID().replaceAll("-", "");
  made.push(url.pathname.slice(1));
  await ensureDatabase(url.href);
  return { url: url.href, connection: await connectMySQL(url.href) };
}

/** What 0.6.0's `make migrate` did: drizzle's migrator, the history in fstack_ts_migrations. */
async function migrateAsBefore(connection: Connection, folder: string) {
  await migrate(drizzle(connection), { migrationsFolder: folder, migrationsTable: "fstack_ts_migrations" });
}

async function tables(connection: Connection) {
  const [rows] = await connection.query<RowDataPacket[]>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY 1",
  );
  return rows.map((row) => String(row.name));
}

async function names(connection: Connection, view: "statistics" | "table_constraints") {
  const column = view === "statistics" ? "index_name" : "constraint_name";
  const [rows] = await connection.query<RowDataPacket[]>(
    `SELECT DISTINCT table_name AS t, ${column} AS n FROM information_schema.${view} WHERE table_schema = DATABASE() ORDER BY 1, 2`,
  );
  return rows.map((row) => `${row.t}.${row.n}`);
}

async function routines(connection: Connection) {
  const [rows] = await connection.query<RowDataPacket[]>(
    "SELECT routine_name AS name FROM information_schema.routines WHERE routine_schema = DATABASE()",
  );
  return rows.map((row) => String(row.name));
}

async function history(connection: Connection, table = "sys_migrations") {
  const [rows] = await connection.query<RowDataPacket[]>("SELECT created_at FROM ?? ORDER BY id", [table]);
  return rows.map((row) => Number(row.created_at));
}

async function expectRenamed(connection: Connection) {
  const present = await tables(connection);
  for (const [old, now] of Object.entries(RENAMED)) {
    expect(present).toContain(now);
    expect(present).not.toContain(old);
    const [[{ n }]] = await connection.query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM ??", [now]);
    expect(Number(n)).toBe(1);
  }
  expect(present).toContain("sys_migrations");
  expect(present).not.toContain("fstack_ts_migrations");
  const indexes = await names(connection, "statistics");
  for (const [table, key] of KEYS) expect(indexes).toContain(`${table}.${key}`);
  const ours = new Set(Object.values(RENAMED));
  expect(indexes.filter((name) => ours.has(name.split(".")[0]) && name.includes(".fstack_ts_"))).toEqual([]);
  const [fks] = await connection.query<RowDataPacket[]>(
    `SELECT table_name AS t, constraint_name AS n, referenced_table_name AS r FROM information_schema.referential_constraints
     WHERE constraint_schema = DATABASE() ORDER BY 1`,
  );
  expect(fks.filter((fk) => fk.t === "master_prompt_versions").map((fk) => `${fk.n} → ${fk.r}`))
    .toEqual(["master_prompt_versions_prompt → master_prompts"]);
  expect(await routines(connection)).toEqual([]);
}

test.skipIf(!databaseUrl)("a 0.6.0 database gets the new names, keeping every row", async () => {
  const { url, connection } = await database();
  try {
    await migrateAsBefore(connection, folderWith(["0000_initial", "0001_configure_prompts_jobs"]));
    for (const row of ROWS) await connection.query(row);
    const template = folderWith(TEMPLATE);
    await applyMigrations(connection, template);
    await expectRenamed(connection);
    expect(await history(connection)).toEqual(WHEN);
    const opened = openDatabase(url);
    try {
      await checkSchema(opened.db, template);
    } finally {
      await opened.close();
    }
    const before = [await tables(connection), await names(connection, "statistics"), await names(connection, "table_constraints")];
    await applyMigrations(connection, template); // nothing left to do
    expect([await tables(connection), await names(connection, "statistics"), await names(connection, "table_constraints")]).toEqual(before);
    expect(await history(connection)).toEqual(WHEN);
  } finally {
    await connection.end();
  }
});

test.skipIf(!databaseUrl)("a new database never has the old history table", async () => {
  const { connection } = await database();
  try {
    await applyMigrations(connection, folderWith(TEMPLATE));
    const present = await tables(connection);
    expect(present.filter((name) => name.startsWith("fstack_ts_"))).toEqual([]);
    expect(present).toContain("sys_migrations");
    expect(await history(connection)).toEqual(WHEN);
  } finally {
    await connection.end();
  }
});

test.skipIf(!databaseUrl)("a project's own newer migration doesn't hide the rename", async () => {
  const { connection } = await database();
  try {
    await migrateAsBefore(connection, folderWith(["0000_initial", "0001_configure_prompts_jobs", OWN.tag], true));
    for (const row of ROWS) await connection.query(row);
    await connection.query("INSERT INTO fstack_ts_widgets (id, prompt_key) VALUES ('w1', 'summarize')");
    // After `fstack update` and `bun run db:merge`: the project's migration first, then fstack's.
    const merged = folderWith(["0000_initial", "0001_configure_prompts_jobs", OWN.tag, RENAME.tag], true);
    // Drizzle's own migrator skips it: it is older than the last migration applied.
    await migrate(drizzle(connection), { migrationsFolder: merged, migrationsTable: "fstack_ts_migrations" });
    expect(await tables(connection)).toContain("fstack_ts_prompts");
    await applyMigrations(connection, merged);
    await expectRenamed(connection);
    const [fks] = await connection.query<RowDataPacket[]>(
      "SELECT referenced_table_name AS r FROM information_schema.referential_constraints WHERE constraint_schema = DATABASE() AND table_name = 'fstack_ts_widgets'",
    );
    expect(fks.map((fk) => fk.r)).toEqual(["master_prompts"]);
    expect(await history(connection)).toEqual([WHEN[0], WHEN[1], OWN.when, RENAME.when]);
  } finally {
    await connection.end();
  }
});

test.skipIf(!databaseUrl)("a rerun finishes a rename that stopped partway", async () => {
  const { connection } = await database();
  try {
    await migrateAsBefore(connection, folderWith(["0000_initial", "0001_configure_prompts_jobs"]));
    for (const row of ROWS) await connection.query(row);
    // As if it failed right after the tables moved: every key still has its old name.
    await connection.query(
      "RENAME TABLE " + Object.entries({ ...RENAMED, fstack_ts_migrations: "sys_migrations" })
        .map(([old, now]) => `${old} TO ${now}`).join(", "),
    );
    await applyMigrations(connection, folderWith(TEMPLATE));
    await expectRenamed(connection);
    expect(await history(connection)).toEqual(WHEN);
  } finally {
    await connection.end();
  }
});

test.skipIf(!databaseUrl)("a new name another app already uses stops it before anything changes", async () => {
  const { connection } = await database();
  try {
    await migrateAsBefore(connection, folderWith(["0000_initial", "0001_configure_prompts_jobs"]));
    await connection.query("CREATE TABLE sys_sessions (id int primary key)");
    const before = [await tables(connection), await names(connection, "statistics")];
    await expect(applyMigrations(connection, folderWith(TEMPLATE))).rejects.toThrow(/stopped: No table was renamed: .* Already taken: sys_sessions$/);
    expect([await tables(connection), await names(connection, "statistics")]).toEqual(before);
    expect(await history(connection, "fstack_ts_migrations")).toHaveLength(2);
  } finally {
    await connection.end();
  }
});

test.skipIf(!databaseUrl)("a new database with another app's table of the same name is refused before anything is made", async () => {
  const { connection } = await database();
  try {
    // One the rename would make, one 0001 makes, and one the migrations never name.
    for (const name of ["sys_sessions", "fstack_ts_jobs", "other_app_users"]) {
      await connection.query("CREATE TABLE ?? (id int primary key)", [name]);
    }
    await expect(applyMigrations(connection, folderWith(TEMPLATE)))
      .rejects.toThrow(/already has fstack_ts_jobs, sys_sessions, .* Nothing was changed/);
    expect(await tables(connection)).toEqual(["fstack_ts_jobs", "other_app_users", "sys_sessions"]);
    expect(await routines(connection)).toEqual([]);
  } finally {
    await connection.end();
  }
});

test.skipIf(!databaseUrl)("a key a project dropped doesn't hold back its table's other keys", async () => {
  const { connection } = await database();
  try {
    await migrateAsBefore(connection, folderWith(["0000_initial", "0001_configure_prompts_jobs"]));
    await connection.query("DROP INDEX fstack_ts_calls_created ON fstack_ts_llm_calls");
    await connection.query("ALTER TABLE fstack_ts_prompt_versions DROP FOREIGN KEY fstack_ts_prompt_versions_prompt");
    await applyMigrations(connection, folderWith(TEMPLATE));
    const indexes = await names(connection, "statistics");
    for (const [table, key] of KEYS) {
      if (key === "trans_calls_created") expect(indexes).not.toContain(`${table}.${key}`);
      else expect(indexes).toContain(`${table}.${key}`);
    }
    const constraints = await names(connection, "table_constraints");
    expect([...indexes, ...constraints].filter((name) => name.includes(".fstack_ts_"))).toEqual([]);
    expect(constraints).not.toContain("master_prompt_versions.master_prompt_versions_prompt");
    expect(await history(connection)).toEqual(WHEN);
  } finally {
    await connection.end();
  }
});
