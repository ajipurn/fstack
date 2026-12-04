import { drizzle } from "drizzle-orm/mysql2";
import { createConnection, createPool, type RowDataPacket } from "mysql2/promise";

function options(uri: string) {
  const host = new URL(uri).hostname;
  // MySQL 8.4's local container uses caching_sha2_password without a trusted TLS certificate.
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(host);
  return { uri, ...(local ? { allowPublicKeyRetrieval: true } : {}) };
}

export const connectMySQL = (url: string) => createConnection(options(url));

/** Create the URL's database if it is missing (the user needs the right to). True if it did. */
export async function ensureDatabase(url: string) {
  const server = new URL(url);
  const name = decodeURIComponent(server.pathname.slice(1));
  if (!name) throw new Error("APP_DATABASE_URL must name a database: mysql://user:password@host:3306/<database>.");
  server.pathname = "/";
  const connection = await connectMySQL(server.href);
  try {
    const [found] = await connection.query<RowDataPacket[]>(
      "SELECT 1 FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?",
      [name],
    );
    if (found.length) return false;
    await connection.query("CREATE DATABASE ?? CHARACTER SET utf8mb4", [name]);
    return true;
  } finally {
    await connection.end();
  }
}

export function openDatabase(url: string) {
  const pool = createPool({ ...options(url), connectionLimit: 10 });
  return { db: drizzle(pool), close: () => pool.end() };
}

export type Database = ReturnType<typeof openDatabase>["db"];

/** The pool or an open transaction: services take either, so callers decide the transaction. */
export type Executor = Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

/** UTC ISO-8601 with milliseconds (24 characters), sortable as text. */
export const stamp = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
