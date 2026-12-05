import { getTableName, is } from "drizzle-orm";
import { MySqlTable } from "drizzle-orm/mysql-core";
import { defineConfig } from "drizzle-kit";
import * as schema from "./src/schema";

export default defineConfig({
  dialect: "mysql",
  schema: "./src/schema.ts",
  out: "./drizzle",
  // drizzle-kit push, pull and studio see only the tables schema.ts defines, by exact name, so
  // they never touch another app's tables in a shared database (`generate` reads no database).
  tablesFilter: Object.values(schema).filter((value) => is(value, MySqlTable)).map((table) => getTableName(table)),
  // Migrations run with `make migrate` (src/migrate.ts), which keeps the history here too.
  migrations: { table: "sys_migrations" },
});
