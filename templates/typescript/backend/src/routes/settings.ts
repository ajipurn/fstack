import { createRoute } from "@hono/zod-openapi";
import * as contract from "../contracts";
import { getSettings, updateSettings } from "../services/settings";
import { invalid, json, ok, protectedErrors, readSecurity, writeSecurity, type Register } from "./shared";

export const registerSettings: Register = (app, { db }, auth) => {
  const tags = ["Configure"];

  app.openapi(createRoute({
    method: "get", path: "/api/settings", tags, security: readSecurity, middleware: [auth.requireActor] as const,
    summary: "Workspace settings",
    responses: { 200: ok(contract.workspaceSettings), ...protectedErrors },
  }), async (c) => c.json(await getSettings(db), 200));

  app.openapi(createRoute({
    method: "put", path: "/api/settings", tags, security: writeSecurity, middleware: [auth.requireActor] as const,
    summary: "Change workspace settings",
    description: "Fields left out keep their value. Applies to everyone who signs in.",
    request: { body: { required: true, content: json(contract.settingsUpdate) } },
    responses: { 200: ok(contract.workspaceSettings), 400: invalid, ...protectedErrors },
  }), async (c) => {
    const body = c.req.valid("json");
    return c.json(await db.transaction((tx) => updateSettings(tx, c.get("actor").via, body)), 200);
  });
};
