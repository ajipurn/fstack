import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { readDatabaseUrl } from "./config";
import { connectMySQL, ensureDatabase } from "./db";

const url = readDatabaseUrl();
if (await ensureDatabase(url)) console.log(`Created the database ${decodeURIComponent(new URL(url).pathname.slice(1))}.`);
const connection = await connectMySQL(url);
try {
  await migrate(drizzle(connection), {
    migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
    migrationsTable: "fstack_ts_migrations",
  });
  console.log("MySQL migrations applied.");
} finally {
  await connection.end();
}
