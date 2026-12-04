import { OpenAPIHono } from "@hono/zod-openapi";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { createAuth, SESSION_COOKIE, type Env } from "./auth";
import type { Config } from "./config";
import type { Database } from "./db";
import { ApiError } from "./errors";
import type { ProviderFetch } from "./llm/backends";
import { registerAuth } from "./routes/auth";
import { registerHealth } from "./routes/health";
import { registerJobs } from "./routes/jobs";
import { registerModels } from "./routes/models";
import { registerPrompts } from "./routes/prompts";
import { registerProviders } from "./routes/providers";
import { registerRuns } from "./routes/runs";
import { registerSettings } from "./routes/settings";
import type { Register } from "./routes/shared";
import { registerUsage } from "./routes/usage";

const AREAS: Register[] = [
  registerHealth, registerAuth, registerProviders, registerModels, registerSettings,
  registerPrompts, registerRuns, registerJobs, registerUsage,
];

/** `send` reaches model providers and models.dev; tests pass a fake. */
export function createApp(db: Database, config: Config, send: ProviderFetch = fetch) {
  const app = new OpenAPIHono<Env>({
    // `detail` carries the messages so the dashboard can show why (a provider's base URL…).
    defaultHook: (result, c) => {
      if (result.success) return;
      const issues = result.error.issues.map((issue) => ({
        field: issue.path.map(String).join("."),
        message: issue.message,
      }));
      const detail = [...new Set(issues.map((issue) => issue.message))].join("; ") || "Invalid request.";
      return c.json({ detail, issues }, 400);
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
    // 499 (run stopped) is not in Hono's status list.
    if (error instanceof ApiError) return c.json({ detail: error.message }, error.status as ContentfulStatusCode);
    // Driver/provider errors can contain SQL arguments or credentials. Return a generic message.
    console.error("Unhandled API error", error.name);
    return c.json({ detail: "Something went wrong." }, 500);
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

  const deps = { db, config, send };
  for (const register of AREAS) register(app, deps, auth);
  return app;
}
