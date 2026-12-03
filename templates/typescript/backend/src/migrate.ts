import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { readDatabaseUrl } from "./config";
import { connectMySQL } from "./db";

const connection = await connectMySQL(readDatabaseUrl());
try {
  await migrate(drizzle(connection), {
    migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
    migrationsTable: "fstack_ts_migrations",
  });
  console.log("MySQL migrations applied.");
} finally {
  await connection.end();
}
