import { createRoute } from "@hono/zod-openapi";
import { sql } from "drizzle-orm";
import * as contract from "../contracts";
import { workerStatus } from "../services/jobs";
import { ok, type Register } from "./shared";

export const registerHealth: Register = (app, { db, config }) => {
  app.openapi(createRoute({
    method: "get", path: "/api/health", tags: ["Health"],
    summary: "Liveness, database round trip and worker status",
    description: "Public. The dashboard polls it to show whether a worker is online.",
    responses: { 200: ok(contract.health) },
  }), async (c) => {
    const started = performance.now();
    await db.execute(sql`select 1`);
    const database_ms = Math.round((performance.now() - started) * 10) / 10;
    return c.json({
      status: "ok" as const,
      environment: config.environment,
      database_ms,
      worker: await workerStatus(db),
    }, 200);
  });
};
