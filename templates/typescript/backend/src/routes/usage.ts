import { createRoute, z } from "@hono/zod-openapi";
import * as contract from "../contracts";
import { ApiError } from "../errors";
import { record } from "../services/audit";
import { callDetail, clearCalls, recentCalls, usageSummary } from "../services/calls";
import { invalid, ok, protectedErrors, readSecurity, writeSecurity, type Register } from "./shared";

export const registerUsage: Register = (app, { db }, auth) => {
  app.openapi(createRoute({
    method: "get", path: "/api/usage/summary", tags: ["Usage"], security: readSecurity, middleware: [auth.requireActor] as const,
    request: { query: contract.daysQuery },
    responses: { 200: ok(contract.usage), 400: invalid, ...protectedErrors },
  }), async (c) => c.json(await usageSummary(db, c.req.valid("query").days), 200));

  app.openapi(createRoute({
    method: "get", path: "/api/usage/calls", tags: ["Usage"], security: readSecurity, middleware: [auth.requireActor] as const,
    request: { query: contract.callsQuery },
    responses: { 200: ok(z.array(contract.call)), 400: invalid, ...protectedErrors },
  }), async (c) => c.json(await recentCalls(db, c.req.valid("query")), 200));

  app.openapi(createRoute({
    method: "delete", path: "/api/usage/calls", tags: ["Usage"], security: writeSecurity, middleware: [auth.requireActor] as const,
    summary: "Wipe usage history",
    description: "Deletes every recorded call. Prompts, providers and prices stay.",
    responses: { 200: ok(contract.cleared), ...protectedErrors },
  }), async (c) => {
    const deleted = await db.transaction(async (tx) => {
      const count = await clearCalls(tx);
      await record(tx, c.get("actor").via, "usage", "usage.cleared", { calls: count });
      return count;
    });
    return c.json({ deleted }, 200);
  });

  app.openapi(createRoute({
    method: "get", path: "/api/usage/calls/{id}", tags: ["Usage"], security: readSecurity, middleware: [auth.requireActor] as const,
    request: { params: contract.callId },
    responses: { 200: ok(contract.detail), 400: invalid, ...protectedErrors, 404: invalid },
  }), async (c) => {
    const call = await callDetail(db, c.req.valid("param").id);
    if (!call) throw new ApiError(404, "Call not found.");
    return c.json(call, 200);
  });
};
