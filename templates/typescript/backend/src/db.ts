import { drizzle } from "drizzle-orm/mysql2";
import { createConnection, createPool } from "mysql2/promise";

function options(uri: string) {
  const host = new URL(uri).hostname;
  // MySQL 8.4's local container uses caching_sha2_password without a trusted TLS certificate.
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(host);
  return { uri, ...(local ? { allowPublicKeyRetrieval: true } : {}) };
}

export const connectMySQL = (url: string) => createConnection(options(url));

export function openDatabase(url: string) {
  const pool = createPool({ ...options(url), connectionLimit: 10 });
  return { db: drizzle(pool), close: () => pool.end() };
}

export type Database = ReturnType<typeof openDatabase>["db"];
