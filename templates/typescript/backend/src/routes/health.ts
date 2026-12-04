import { createRoute, z } from "@hono/zod-openapi";
import { sql } from "drizzle-orm";
import { ok, type Register } from "./shared";

export const registerHealth: Register = (app, { db, config }) => {
  app.openapi(createRoute({
    method: "get", path: "/api/health", tags: ["Health"],
    responses: { 200: ok(z.object({ status: z.literal("ok"), environment: z.string() })) },
  }), async (c) => {
    await db.execute(sql`select 1`);
    return c.json({ status: "ok" as const, environment: config.environment }, 200);
  });
};
