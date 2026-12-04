import { createRoute } from "@hono/zod-openapi";
import * as contract from "../contracts";
import { invalid, json, ok, protectedErrors, readSecurity, writeSecurity, type Register } from "./shared";

export const registerAuth: Register = (app, _deps, auth) => {
  app.openapi(createRoute({
    method: "post", path: "/api/auth/login", tags: ["Auth"],
    request: { body: { required: true, content: json(contract.loginInput) } },
    responses: { 200: ok(contract.loginResult), 400: invalid, ...protectedErrors, 429: invalid },
  }), async (c) => {
    const { key } = c.req.valid("json");
    return c.json(await auth.login(c, key), 200);
  });

  app.openapi(createRoute({
    method: "get", path: "/api/auth/me", tags: ["Auth"], security: readSecurity, middleware: [auth.requireActor] as const,
    responses: { 200: ok(contract.session), ...protectedErrors },
  }), (c) => c.json(c.get("actor"), 200));

  app.openapi(createRoute({
    method: "post", path: "/api/auth/logout", tags: ["Auth"], security: writeSecurity, middleware: [auth.requireActor] as const,
    responses: { 204: { description: "Signed out" }, ...protectedErrors },
  }), async (c) => {
    await auth.logout(c);
    return c.body(null, 204);
  });
};
