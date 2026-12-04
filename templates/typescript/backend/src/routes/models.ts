import { createRoute, z } from "@hono/zod-openapi";
import * as contract from "../contracts";
import { record } from "../services/audit";
import {
  catalogSummary, fetchCatalog, listCatalogs, priceRow, searchModels, setManualPrice, syncCatalog,
} from "../services/pricing";
import { invalid, json, ok, protectedErrors, readSecurity, writeSecurity, type Register } from "./shared";

export const registerModels: Register = (app, { db, config, send }, auth) => {
  const tags = ["Configure"];

  app.openapi(createRoute({
    method: "get", path: "/api/models", tags, security: readSecurity, middleware: [auth.requireActor] as const,
    summary: "Search model prices",
    request: { query: contract.modelsQuery },
    responses: { 200: ok(contract.modelsResponse), 400: invalid, ...protectedErrors },
  }), async (c) => {
    const { catalog, q, limit } = c.req.valid("query");
    return c.json({
      summary: await catalogSummary(db),
      catalogs: await listCatalogs(db),
      models: await searchModels(db, { catalog, q, limit }),
    }, 200);
  });

  app.openapi(createRoute({
    method: "post", path: "/api/models/sync", tags, security: writeSecurity, middleware: [auth.requireActor] as const,
    summary: "Sync prices from models.dev",
    description: "Reloads the catalogs in use. Prices you set by hand stay.",
    responses: { 200: ok(contract.syncResult), ...protectedErrors, 422: invalid, 502: invalid },
  }), async (c) => {
    const data = await fetchCatalog(config.modelsDevUrl, send); // download outside the transaction
    const result = await db.transaction(async (tx) => {
      const synced = await syncCatalog(tx, data);
      await record(tx, c.get("actor").via, "models.dev", "prices.synced", synced);
      return synced;
    });
    return c.json(result, 200);
  });

  app.openapi(createRoute({
    method: "put", path: "/api/models/manual", tags, security: writeSecurity, middleware: [auth.requireActor] as const,
    summary: "Set a price by hand",
    description: "USD per 1M tokens. A models.dev sync never overwrites it.",
    request: { body: { required: true, content: json(contract.manualPrice) } },
    responses: { 200: ok(z.array(contract.catalogModel)), 400: invalid, ...protectedErrors },
  }), async (c) => {
    const body = c.req.valid("json");
    const row = await db.transaction(async (tx) => {
      await setManualPrice(tx, body.catalog_id, body.model_id, body, body.name);
      await record(tx, c.get("actor").via, `${body.catalog_id}/${body.model_id}`, "prices.manual_set");
      return priceRow(tx, body.catalog_id, body.model_id);
    });
    return c.json(row ? [row] : [], 200);
  });
};
