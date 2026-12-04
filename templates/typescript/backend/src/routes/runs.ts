import { createRoute } from "@hono/zod-openapi";
import * as contract from "../contracts";
import { run } from "../services/runs";
import { invalid, json, ok, protectedErrors, writeSecurity, type Register } from "./shared";

export const registerRuns: Register = (app, deps, auth) => {
  app.openapi(createRoute({
    method: "post", path: "/api/runs", tags: ["Runs"], security: writeSecurity, middleware: [auth.requireActor] as const,
    summary: "Run a prompt on a provider and model",
    description: "Synchronous. Closing the request stops the run: no new provider request or retry starts " +
      "(one already sent finishes and is recorded, since it may be billed).",
    request: { body: { required: true, content: json(contract.runInput) } },
    responses: {
      200: ok(contract.runResult), 400: invalid, ...protectedErrors, 404: invalid, 409: invalid, 422: invalid,
      499: invalid, 500: invalid, 502: invalid,
    },
  }), async (c) => {
    const actor = c.get("actor").via;
    const result = await run(deps, c.req.valid("json"), {
      source: actor === "dashboard" ? "dashboard" : "api",
      userId: actor,
      signal: c.req.raw.signal,
    });
    return c.json(result, 200);
  });
};
