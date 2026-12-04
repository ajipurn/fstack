import { createRoute, z } from "@hono/zod-openapi";
import * as contract from "../contracts";
import { recent } from "../services/audit";
import * as prompts from "../services/prompts";
import { invalid, json, ok, protectedErrors, readSecurity, writeSecurity, type Register } from "./shared";

const tags = ["Prompts"];
const param = { params: contract.promptKey };
const body = <S extends z.ZodType>(schema: S) => ({ body: { required: true, content: json(schema) } });

export const registerPrompts: Register = (app, { db }, auth) => {
  app.openapi(createRoute({
    tags, security: readSecurity, middleware: [auth.requireActor] as const, method: "get", path: "/api/prompts",
    responses: { 200: ok(z.array(contract.promptSummary)), ...protectedErrors },
  }), async (c) => c.json(await prompts.listPrompts(db), 200));

  app.openapi(createRoute({
    tags, security: writeSecurity, middleware: [auth.requireActor] as const, method: "post", path: "/api/prompts",
    summary: "Create a prompt", description: "Its first version is a draft: publish it before runs can use it.",
    request: body(contract.promptCreate),
    responses: { 201: ok(contract.promptDetail, "Created"), 400: invalid, ...protectedErrors, 409: invalid, 422: invalid },
  }), async (c) => {
    const input = c.req.valid("json");
    const created = await db.transaction((tx) => prompts.create(tx, c.get("actor").via, input));
    return c.json(created, 201);
  });

  app.openapi(createRoute({
    tags, security: readSecurity, middleware: [auth.requireActor] as const, method: "get", path: "/api/prompts/{key}", request: param,
    responses: { 200: ok(contract.promptDetail), ...protectedErrors, 404: invalid },
  }), async (c) => c.json(await prompts.getPrompt(db, c.req.valid("param").key), 200));

  app.openapi(createRoute({
    tags, security: writeSecurity, middleware: [auth.requireActor] as const, method: "put", path: "/api/prompts/{key}", summary: "Rename or describe a prompt",
    request: { ...param, ...body(contract.promptMeta) },
    responses: { 200: ok(contract.promptDetail), 400: invalid, ...protectedErrors, 404: invalid, 409: invalid },
  }), async (c) => {
    const { key } = c.req.valid("param");
    const input = c.req.valid("json");
    return c.json(await db.transaction((tx) => prompts.updateMeta(tx, key, input)), 200);
  });

  app.openapi(createRoute({
    tags, security: writeSecurity, middleware: [auth.requireActor] as const, method: "delete", path: "/api/prompts/{key}", summary: "Delete a prompt and its versions",
    description: "Usage history keeps the prompt key.",
    request: param,
    responses: { 204: { description: "Deleted" }, ...protectedErrors, 404: invalid },
  }), async (c) => {
    const { key } = c.req.valid("param");
    await db.transaction((tx) => prompts.deletePrompt(tx, c.get("actor").via, key));
    return c.body(null, 204);
  });

  app.openapi(createRoute({
    tags, security: readSecurity, middleware: [auth.requireActor] as const, method: "get", path: "/api/prompts/{key}/history", summary: "Audit events of a prompt",
    request: param,
    responses: { 200: ok(z.array(contract.auditEvent)), ...protectedErrors },
  }), async (c) => c.json(await recent(db, `prompt:${c.req.valid("param").key}`), 200));

  app.openapi(createRoute({
    tags, security: writeSecurity, middleware: [auth.requireActor] as const, method: "post", path: "/api/prompts/{key}/draft", summary: "Start a draft",
    description: "Copies `from_version_id`, else the active version, else the newest. A prompt has at most one draft.",
    request: { ...param, ...body(contract.draftStart) },
    responses: {
      201: ok(contract.promptDetail, "Created"), 400: invalid, ...protectedErrors, 404: invalid, 409: invalid, 422: invalid,
    },
  }), async (c) => {
    const { key } = c.req.valid("param");
    const { from_version_id } = c.req.valid("json");
    const detail = await db.transaction((tx) => prompts.startDraft(tx, c.get("actor").via, key, from_version_id));
    return c.json(detail, 201);
  });

  app.openapi(createRoute({
    tags, security: writeSecurity, middleware: [auth.requireActor] as const, method: "put", path: "/api/prompts/{key}/draft", summary: "Save the draft",
    request: { ...param, ...body(contract.draftSave) },
    responses: {
      200: ok(contract.promptVersion), 400: invalid, ...protectedErrors, 404: invalid, 409: invalid, 422: invalid,
    },
  }), async (c) => {
    const { key } = c.req.valid("param");
    const input = c.req.valid("json");
    return c.json(await db.transaction((tx) => prompts.saveDraft(tx, key, input)), 200);
  });

  app.openapi(createRoute({
    tags, security: writeSecurity, middleware: [auth.requireActor] as const, method: "delete", path: "/api/prompts/{key}/draft", summary: "Discard the draft",
    request: param,
    responses: { 204: { description: "Discarded" }, ...protectedErrors, 404: invalid },
  }), async (c) => {
    const { key } = c.req.valid("param");
    await db.transaction((tx) => prompts.discardDraft(tx, c.get("actor").via, key));
    return c.body(null, 204);
  });

  app.openapi(createRoute({
    tags, security: writeSecurity, middleware: [auth.requireActor] as const, method: "post", path: "/api/prompts/{key}/draft/publish", summary: "Publish the draft",
    description: "Published versions are immutable and stamped with a SHA-256 digest of their text.",
    request: { ...param, ...body(contract.publishInput) },
    responses: { 200: ok(contract.promptDetail), 400: invalid, ...protectedErrors, 409: invalid, 422: invalid },
  }), async (c) => {
    const { key } = c.req.valid("param");
    const input = c.req.valid("json");
    return c.json(await db.transaction((tx) => prompts.publish(tx, c.get("actor").via, key, input)), 200);
  });

  app.openapi(createRoute({
    tags, security: writeSecurity, middleware: [auth.requireActor] as const, method: "post", path: "/api/prompts/{key}/activate", summary: "Make a published version active",
    description: "Runs use the active version by default; activating an older one rolls back.",
    request: { ...param, ...body(contract.activateInput) },
    responses: { 200: ok(contract.promptDetail), 400: invalid, ...protectedErrors, 404: invalid, 422: invalid },
  }), async (c) => {
    const { key } = c.req.valid("param");
    const { version_id } = c.req.valid("json");
    return c.json(await db.transaction((tx) => prompts.activate(tx, c.get("actor").via, key, version_id)), 200);
  });
};
