import { createRoute, z } from "@hono/zod-openapi";
import * as contract from "../contracts";
import { loadMissingCatalogs } from "../services/pricing";
import {
  createProvider, deleteProvider, listProviders, probeSpec, runProbe, saveProbe, updateProvider,
} from "../services/providers";
import { invalid, json, ok, protectedErrors, readSecurity, writeSecurity, type Register } from "./shared";

export const registerProviders: Register = (app, { db, config, send }, auth) => {
  // After the save commits: bring in the prices of a catalog the provider now uses. The
  // download holds no transaction, and a failure leaves the provider saved (Models → Sync).
  const loadPrices = () => loadMissingCatalogs(db, config.modelsDevUrl, send);
  const tags = ["Configure"];

  app.openapi(createRoute({
    method: "get", path: "/api/providers", tags, security: readSecurity, middleware: [auth.requireActor] as const,
    summary: "List providers",
    responses: { 200: ok(z.array(contract.provider)), ...protectedErrors },
  }), async (c) => c.json(await listProviders(db), 200));

  app.openapi(createRoute({
    method: "post", path: "/api/providers", tags, security: writeSecurity, middleware: [auth.requireActor] as const,
    summary: "Add a provider",
    description: "The key is encrypted at rest and never returned. Prices for the provider's catalog load after the save.",
    request: { body: { required: true, content: json(contract.providerWrite) } },
    responses: { 201: ok(contract.provider, "Created"), 400: invalid, ...protectedErrors, 409: invalid, 422: invalid },
  }), async (c) => {
    const body = c.req.valid("json");
    const created = await db.transaction((tx) => createProvider(tx, config, c.get("actor").via, body));
    await loadPrices();
    return c.json(created, 201);
  });

  app.openapi(createRoute({
    method: "put", path: "/api/providers/{id}", tags, security: writeSecurity, middleware: [auth.requireActor] as const,
    summary: "Edit a provider",
    description: "Send the `revision` you loaded; another save since answers 409. Blank key fields keep the stored " +
      "key, which is only sent to the kind and base URL it was saved for.",
    request: { params: contract.providerId, body: { required: true, content: json(contract.providerUpdate) } },
    responses: { 200: ok(contract.provider), 400: invalid, ...protectedErrors, 404: invalid, 409: invalid, 422: invalid },
  }), async (c) => {
    const body = c.req.valid("json");
    const { id } = c.req.valid("param");
    const updated = await db.transaction((tx) => updateProvider(tx, config, c.get("actor").via, id, body));
    await loadPrices();
    return c.json(updated, 200);
  });

  app.openapi(createRoute({
    method: "delete", path: "/api/providers/{id}", tags, security: writeSecurity, middleware: [auth.requireActor] as const,
    summary: "Remove a provider",
    description: "Recorded calls keep the provider's name.",
    request: { params: contract.providerId },
    responses: { 204: { description: "Removed" }, ...protectedErrors, 404: invalid },
  }), async (c) => {
    const { id } = c.req.valid("param");
    await db.transaction((tx) => deleteProvider(tx, c.get("actor").via, id));
    return c.body(null, 204);
  });

  app.openapi(createRoute({
    method: "post", path: "/api/providers/probe", tags, security: writeSecurity, middleware: [auth.requireActor] as const,
    summary: "Test a connection",
    description: "Loads the model list of a saved provider (`provider_id`) or a draft, spending no tokens. " +
      "A failed test is a 200 with `ok: false`. A saved provider keeps the result and, on success, the list.",
    request: { body: { required: true, content: json(contract.providerProbe) } },
    responses: { 200: ok(contract.probeResult), 400: invalid, ...protectedErrors, 404: invalid, 422: invalid },
  }), async (c) => {
    const body = c.req.valid("json");
    const { spec, storedId } = await probeSpec(db, config, body);
    const result = await runProbe(spec, body.models, send);
    if (storedId) await db.transaction((tx) => saveProbe(tx, c.get("actor").via, storedId, result));
    return c.json(result, 200);
  });
};
