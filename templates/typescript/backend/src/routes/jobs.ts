import { createRoute } from "@hono/zod-openapi";
import * as contract from "../contracts";
import { cancelJob, getJob, recentJobs, retryJob, submit, workerStatus } from "../services/jobs";
import { invalid, json, ok, protectedErrors, readSecurity, writeSecurity, type Register } from "./shared";

export const registerJobs: Register = (app, { db }, auth) => {
  app.openapi(createRoute({
    method: "get", path: "/api/jobs", tags: ["Jobs"], security: readSecurity, middleware: [auth.requireActor] as const,
    summary: "Worker status and the latest 30 jobs",
    responses: { 200: ok(contract.jobList), ...protectedErrors },
  }), async (c) => {
    const [worker, jobs] = await Promise.all([workerStatus(db), recentJobs(db)]);
    return c.json({ worker, jobs }, 200);
  });

  app.openapi(createRoute({
    method: "post", path: "/api/jobs", tags: ["Jobs"], security: writeSecurity, middleware: [auth.requireActor] as const,
    summary: "Queue a job for the worker",
    description: "`llm.run` takes a run request as its payload. The payload is checked before the job is queued.",
    request: { body: { required: true, content: json(contract.jobInput) } },
    responses: { 202: ok(contract.job, "Queued"), 400: invalid, ...protectedErrors, 422: invalid },
  }), async (c) => {
    const { kind, payload } = c.req.valid("json");
    return c.json(await submit(db, c.get("actor").via, kind, payload), 202);
  });

  app.openapi(createRoute({
    method: "get", path: "/api/jobs/{id}", tags: ["Jobs"], security: readSecurity, middleware: [auth.requireActor] as const,
    request: { params: contract.jobId },
    responses: { 200: ok(contract.job), 400: invalid, ...protectedErrors, 404: invalid },
  }), async (c) => c.json(await getJob(db, c.req.valid("param").id), 200));

  app.openapi(createRoute({
    method: "post", path: "/api/jobs/{id}/cancel", tags: ["Jobs"], security: writeSecurity, middleware: [auth.requireActor] as const,
    summary: "Cancel a queued or running job",
    description: "A running job stops before its next provider request or retry, and its result is dropped.",
    request: { params: contract.jobId },
    responses: { 200: ok(contract.job), 400: invalid, ...protectedErrors, 404: invalid, 409: invalid },
  }), async (c) => c.json(await cancelJob(db, c.req.valid("param").id), 200));

  app.openapi(createRoute({
    method: "post", path: "/api/jobs/{id}/retry", tags: ["Jobs"], security: writeSecurity, middleware: [auth.requireActor] as const,
    summary: "Queue a failed, interrupted or cancelled job again",
    request: { params: contract.jobId },
    responses: { 202: ok(contract.job, "Queued"), 400: invalid, ...protectedErrors, 404: invalid, 409: invalid, 422: invalid },
  }), async (c) => c.json(await retryJob(db, c.get("actor").via, c.req.valid("param").id), 202));
};
