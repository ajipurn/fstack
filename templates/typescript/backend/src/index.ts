import { createApp } from "./app";
import { readConfig, readDatabaseUrl } from "./config";
import { openDatabase } from "./db";

const config = readConfig();
const database = openDatabase(readDatabaseUrl());
const app = createApp(database.db, config);
const server = Bun.serve({
  hostname: config.host,
  port: config.port,
  idleTimeout: 120,
  fetch: app.fetch,
});
console.log("API listening on " + server.url.href);
