// `make prices` (`bun run prices`): refresh model prices from models.dev for the catalogs in
// use. Manual prices are kept.
import { readConfig, readDatabaseUrl } from "../config";
import { openDatabase } from "../db";
import { ApiError } from "../errors";
import { checkSchema } from "../migrate";
import { fetchCatalog, syncCatalog } from "../services/pricing";
import { toolConfig } from "./shared";

const config = readConfig(toolConfig());
const database = openDatabase(readDatabaseUrl());
try {
  await checkSchema(database.db);
  const data = await fetchCatalog(config.modelsDevUrl);
  const result = await database.db.transaction((tx) => syncCatalog(tx, data));
  console.log(`${result.models} models · ${result.catalogs} catalogs · ${result.manual_kept} manual overrides kept`);
} catch (error) {
  console.error(error instanceof ApiError || error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await database.close();
}
