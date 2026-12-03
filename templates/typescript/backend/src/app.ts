import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { sql } from "drizzle-orm";
import { Effect, Result } from "effect";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { createAuth, SESSION_COOKIE, type Env } from "./auth";
import type { Config } from "./config";
import * as contract from "./contracts";
import type { Database } from "./db";
import { ApiError } from "./errors";
import { PROMPT, provider, runPrompt, type ProviderFetch, type RunError } from "./llm";
import { callDetail, recentCalls, usageSummary } from "./usage";

const json = <S extends z.ZodType>(schema: S) => ({ "application/json": { schema } });
const ok = <S extends z.ZodType>(schema: S) => ({ description: "Success", content: json(schema) });
const invalid = contract.errorResponse;
const protectedErrors = { 401: invalid, 403: invalid };
const readSecurity: Record<string, string[]>[] = [{ Bearer: [] }, { SessionCookie: [] }];
const writeSecurity: Record<string, string[]>[] = [{ Bearer: [] }, { SessionCookie: [], Csrf: [] }];
const runErrorStatus = {
  InvalidModel: 400,
  RunStopped: 408,
  UsageWriteFailed: 500,
  InvalidProviderResponse: 502,
  ProviderRejected: 502,
  ProviderTransportError: 502,
  RetryableRejection: 502,
  ProviderUnavailable: 503,
  ProviderTimedOut: 504,
} satisfies Record<RunError["_tag"], ApiError["status"]>;

export function createApp(db: Database, config: Config, send: ProviderFetch = fetch) {
  const app = new OpenAPIHono<Env>({
    defaultHook: (result, c) => {
      if (!result.success) return c.json({ detail: "Invalid request.", issues: result.error.issues.map((issue) => ({
        field: issue.path.map(String).join("."),
        message: issue.message,
      })) }, 400);
    },
  });
  const auth = createAuth(db, config);

  app.use("*", secureHeaders());
  app.use("/api/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.use("/api/*", bodyLimit({
    maxSize: 256 * 1024,
    onError: (c) => c.json({ detail: "Request is too large." }, 413),
  }));
  app.notFound((c) => c.json({ detail: "Not found." }, 404));
  app.onError((error, c) => {
    if (error instanceof ApiError) return c.json({ detail: error.message }, error.status);
    // Driver/provider errors can contain SQL arguments or credentials. Return a generic message.
    console.error("Unhandled API error", error.name);
    return c.json({ detail: "Something went wrong." }, 500);
  });

  app.openapi(createRoute({
    method: "get", path: "/api/health", tags: ["Health"],
    responses: { 200: ok(z.object({ status: z.literal("ok"), environment: z.string() })) },
  }), async (c) => {
    await db.execute(sql`select 1`);
    return c.json({ status: "ok" as const, environment: config.environment }, 200);
  });

  app.openapi(createRoute({
    method: "post", path: "/api/auth/login", tags: ["Auth"],
    request: { body: { required: true, content: json(contract.loginInput) } },
    responses: { 200: ok(contract.loginResult), 400: invalid, ...protectedErrors, 429: invalid },
  }), async (c) => {
    const { key } = c.req.valid("json");
    return c.json(await auth.login(c, key), 200);
  });

  if (config.environment !== "production") {
    app.openAPIRegistry.registerComponent("securitySchemes", "Bearer", { type: "http", scheme: "bearer" });
    app.openAPIRegistry.registerComponent("securitySchemes", "SessionCookie", {
      type: "apiKey", in: "cookie", name: SESSION_COOKIE,
    });
    app.openAPIRegistry.registerComponent("securitySchemes", "Csrf", {
      type: "apiKey", in: "header", name: "X-CSRF-Token",
    });
    app.doc31("/api/openapi.json", { openapi: "3.1.0", info: { title: "Fstack Starter API", version: "1.0.0" } });
  }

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

  app.openapi(createRoute({
    method: "get", path: "/api/providers", tags: ["Run"], security: readSecurity, middleware: [auth.requireActor] as const,
    responses: { 200: ok(z.array(contract.provider)), ...protectedErrors },
  }), (c) => c.json([provider(config.llm)], 200));

  app.openapi(createRoute({
    method: "get", path: "/api/prompts", tags: ["Run"], security: readSecurity, middleware: [auth.requireActor] as const,
    responses: { 200: ok(z.array(contract.prompt)), ...protectedErrors },
  }), (c) => c.json([{ key: PROMPT.key, name: PROMPT.name, version: PROMPT.version }], 200));

  app.openapi(createRoute({
    method: "post", path: "/api/runs", tags: ["Run"], security: writeSecurity, middleware: [auth.requireActor] as const,
    request: { body: { required: true, content: json(contract.runInput) } },
    responses: { 200: ok(contract.runResult), 400: invalid, ...protectedErrors, 408: invalid, 500: invalid, 502: invalid, 503: invalid, 504: invalid },
  }), async (c) => {
    const run = runPrompt(db, config.llm, c.req.valid("json"), c.get("actor").via, c.req.raw.signal, send);
    const result = await Effect.runPromise(Effect.result(run));
    if (Result.isFailure(result)) {
      const error = result.failure;
      throw new ApiError(runErrorStatus[error._tag], error.message);
    }
    return c.json(result.success, 200);
  });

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
    method: "get", path: "/api/usage/calls/{id}", tags: ["Usage"], security: readSecurity, middleware: [auth.requireActor] as const,
    request: { params: contract.callId },
    responses: { 200: ok(contract.detail), 400: invalid, ...protectedErrors, 404: invalid },
  }), async (c) => {
    const call = await callDetail(db, c.req.valid("param").id);
    if (!call) throw new ApiError(404, "Call not found.");
    return c.json(call, 200);
  });

  return app;
}
