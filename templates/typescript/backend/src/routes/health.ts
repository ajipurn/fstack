import { createRoute } from "@hono/zod-openapi";
import { sql } from "drizzle-orm";
import * as contract from "../contracts";
import { workerStatus } from "../services/jobs";
import { ok, readSecurity, type Register } from "./shared";

export const registerHealth: Register = (app, { db, config }, auth) => {
  app.openapi(createRoute({
    method: "get", path: "/api/health", tags: ["Health"],
    summary: "Liveness, database round trip and worker status",
    description: "Public, as a probe: without a valid session or access key the answer is only "
      + "`{ \"status\": \"ok\" }`, after the same database check. The environment and the worker "
      + "and queue counts are for the signed-in dashboard and callers holding the key.",
    // `{}` first: credentials are optional, and wrong or expired ones count as none (no 401).
    security: [{}, ...readSecurity],
    responses: { 200: ok(contract.health) },
  }), async (c) => {
    const started = performance.now();
    await db.execute(sql`select 1`);
    const database_ms = Math.round((performance.now() - started) * 10) / 10;
    if (!await auth.currentActor(c)) return c.json({ status: "ok" as const }, 200);
    return c.json({
      status: "ok" as const,
      environment: config.environment,
      database_ms,
      worker: await workerStatus(db),
    }, 200);
  });
};
