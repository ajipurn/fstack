// Jobs and the worker against MySQL (set TEST_DATABASE_URL): leases, cancellation,
// expiry, retries, worker presence, health, and an llm.run job processed end to end.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createApp } from "../src/app";
import { SESSION_COOKIE } from "../src/auth";
import { readConfig } from "../src/config";
import { health, job as jobContract, jobList } from "../src/contracts";
import { encrypt, hint } from "../src/crypto";
import { connectMySQL, ensureDatabase, openDatabase, stamp } from "../src/db";
import { placeholders } from "../src/llm/templates";
import { applyMigrations } from "../src/migrate";
import {
  cancelJob, claim, epoch, expireLeases, finish, getJob, heartbeat, INTERRUPTED, retryJob, submit, workerStatus,
} from "../src/services/jobs";
import { syncCatalog } from "../src/services/pricing";
import { digest } from "../src/services/prompts";
import { calls, jobs, prompts, promptVersions, providers, sessions, workerHeartbeats } from "../src/schema";
import { checkSchema, processOne, serve } from "../src/worker";
import { FakeOpenAI, MODELS_DEV, PROVIDER_KEY, signIn } from "./fixtures";

const databaseUrl = process.env.TEST_DATABASE_URL;
const schema = "fstack_test_" + randomUUID().replaceAll("-", "");
const accessKey = "integration-example-access-key-32-characters";
const config = readConfig({
  APP_ACCESS_KEY: accessKey,
  APP_ENVIRONMENT: "test",
  APP_ENCRYPTION_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url"),
  APP_LLM_TIMEOUT_SECONDS: "5",
});
const bearer = { Authorization: "Bearer " + accessKey, "Content-Type": "application/json" };

let admin: Awaited<ReturnType<typeof connectMySQL>> | undefined;
let database: ReturnType<typeof openDatabase> | undefined;
let created = false;
let providerId = "";
beforeAll(async () => {
  if (!databaseUrl) return;
  const url = new URL(databaseUrl);
  url.pathname = "/";
  admin = await connectMySQL(url.href);
  url.pathname = "/" + schema;
  created = await ensureDatabase(url.href);
  const connection = await connectMySQL(url.href);
  try {
    await applyMigrations(connection);
  } finally {
    await connection.end();
  }
  database = openDatabase(url.href);
  const db = database.db;
  await db.transaction((tx) => syncCatalog(tx, MODELS_DEV));
  const now = stamp();
  providerId = randomUUID();
  await db.insert(providers).values({
    id: providerId, name: "OpenAI", kind: "openai", base_url: "https://api.openai.test/v1", catalog_id: "openai",
    models: ["gpt-test-mini"], encrypted_secret: await encrypt(config, JSON.stringify({ api_key: PROVIDER_KEY }), providerId),
    secret_hint: hint(PROVIDER_KEY), created_at: now, updated_at: now,
  });
  const system = "Summarize.";
  const user = "{{text}}";
  const versionId = randomUUID();
  await db.insert(prompts).values({ key: "summarize", name: "Summarize", created_at: now, updated_at: now });
  await db.insert(promptVersions).values({
    id: versionId, prompt_key: "summarize", version: 1, status: "published", system, user_template: user,
    variables: placeholders(system, user), digest: digest(system, user), created_at: now, published_at: now,
  });
  await db.update(prompts).set({ active_version_id: versionId }).where(eq(prompts.key, "summarize"));
});
afterAll(async () => {
  await database?.close();
  if (created) await admin?.query("DROP DATABASE `" + schema + "`");
  await admin?.end();
});

const db = () => database!.db;
const runPayload = (text = "Some text.") => ({ prompt_key: "summarize", provider_id: providerId, model: "gpt-test-mini", variables: { text } });
const claimNext = () => db().transaction(async (tx) => {
  await expireLeases(tx);
  return claim(tx);
});
/** Leave nothing queued or running for the next test. */
const drain = () => db().delete(jobs);

test.skipIf(!databaseUrl)("checks the payload before queueing", async () => {
  await drain();
  await expect(submit(db(), "api", "nope", {})).rejects.toMatchObject({ status: 422, message: "Unknown job kind 'nope'." });
  await expect(submit(db(), "api", "llm.run", { prompt_key: "summarize" }))
    .rejects.toMatchObject({ status: 422, message: "Invalid llm.run payload: provider_id, model." });
  const queued = await submit(db(), "dashboard", "llm.run", runPayload());
  expect(jobContract.parse(queued)).toMatchObject({ kind: "llm.run", status: "queued", attempts: 0, created_by: "dashboard", result: null });
  expect(queued.payload).toEqual(runPayload());
});

test.skipIf(!databaseUrl)("leases are fenced: heartbeat and finish need the token, a cancel breaks the lease", async () => {
  await drain();
  const queued = await submit(db(), "api", "llm.run", runPayload());
  const claimed = await claimNext();
  expect(claimed?.job.id).toBe(queued.id);
  expect(await claimNext()).toBeNull();
  const { token } = claimed!;
  const running = await getJob(db(), queued.id);
  expect(running).toMatchObject({ status: "running", attempts: 1 });
  expect(running.started_at).not.toBeNull();

  expect(await heartbeat(db(), queued.id, token)).toBe(true);
  expect(await heartbeat(db(), queued.id, randomUUID())).toBe(false);
  expect(await finish(db(), queued.id, randomUUID(), { result: { text: "stolen" } })).toBe(false);

  const cancelled = await cancelJob(db(), queued.id);
  expect(cancelled).toMatchObject({ status: "cancelled", error: "Cancelled." });
  expect(await heartbeat(db(), queued.id, token)).toBe(false);
  expect(await finish(db(), queued.id, token, { result: { text: "late" } })).toBe(false);
  expect((await getJob(db(), queued.id)).status).toBe("cancelled");
  await expect(cancelJob(db(), queued.id)).rejects.toMatchObject({ status: 409 });
  await expect(cancelJob(db(), randomUUID())).rejects.toMatchObject({ status: 404 });
});

test.skipIf(!databaseUrl)("an expired lease is interrupted, never replayed, and can be retried as a new job", async () => {
  await drain();
  const queued = await submit(db(), "api", "llm.run", runPayload("expire me"));
  const { token } = (await claimNext())!;
  await db().update(jobs).set({ lease_until: epoch() - 1 }).where(eq(jobs.id, queued.id));
  expect(await heartbeat(db(), queued.id, token)).toBe(false);
  expect(await claimNext()).toBeNull();
  const interrupted = await getJob(db(), queued.id);
  expect(interrupted).toMatchObject({ status: "interrupted", error: INTERRUPTED });

  const again = await retryJob(db(), "dashboard", queued.id);
  expect(again.id).not.toBe(queued.id);
  expect(again).toMatchObject({ status: "queued", kind: "llm.run", attempts: 0, created_by: "dashboard" });
  expect(again.payload).toEqual(runPayload("expire me"));
  await expect(retryJob(db(), "api", again.id)).rejects.toMatchObject({ status: 409 });

  const finished = (await claimNext())!;
  expect(await finish(db(), finished.job.id, finished.token, { error: "x".repeat(1200) })).toBe(true);
  expect((await getJob(db(), again.id))).toMatchObject({ status: "failed" });
  expect((await getJob(db(), again.id)).error).toHaveLength(1000);
});

test.skipIf(!databaseUrl)("a worker is online only while its heartbeat is fresh", async () => {
  await drain();
  await db().delete(workerHeartbeats);
  expect(await workerStatus(db())).toEqual({ online: false, workers: 0, queued: 0, running: 0 });
  await db().insert(workerHeartbeats).values({ id: randomUUID(), host: "stale", last_seen: epoch() - 60, started_at: stamp() });
  expect((await workerStatus(db())).online).toBe(false);
  await db().insert(workerHeartbeats).values({ id: randomUUID(), host: "live", last_seen: epoch(), started_at: stamp() });
  await submit(db(), "api", "llm.run", runPayload());
  await submit(db(), "api", "llm.run", runPayload());
  await claimNext();
  expect(await workerStatus(db())).toEqual({ online: true, workers: 1, queued: 1, running: 1 });
  await db().delete(workerHeartbeats);
});

test("health fails while the database is down, whoever asks", async () => {
  const unused = openDatabase("mysql://user:pass@127.0.0.1:1/unused");
  try {
    const app = createApp(unused.db, config);
    expect((await app.request("/api/health")).status).toBe(500);
    expect((await app.request("/api/health", { headers: bearer })).status).toBe(500);
  } finally {
    await unused.close();
  }
});

test.skipIf(!databaseUrl)("health answers anyone, but only a signed-in caller sees the worker; jobs are behind the access key", async () => {
  await drain();
  const app = createApp(db(), config);
  // A probe: credentials that aren't valid count as none, never a 401.
  const anonymous = async (headers: Record<string, string> = {}) => {
    const response = await app.request("/api/health", { headers });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
  };
  const detailed = async (headers: Record<string, string>) => {
    const response = await app.request("/api/health", { headers });
    expect(response.status).toBe(200);
    const body = health.parse(await response.json());
    expect(body).toMatchObject({ status: "ok", environment: "test", worker: { online: false, workers: 0, queued: 0, running: 0 } });
    expect(body.database_ms).toBeGreaterThanOrEqual(0);
  };
  await anonymous();
  await anonymous({ Authorization: "Bearer not-the-access-key" });
  await anonymous({ Authorization: "Basic " + btoa("user:" + accessKey) });
  await anonymous({ Cookie: `${SESSION_COOKIE}=not-a-session` });
  await detailed(bearer);
  const { Cookie } = await signIn(app);
  await detailed({ Cookie });
  await db().update(sessions).set({ expiresAt: new Date(Date.now() - 60_000).toISOString() });
  await anonymous({ Cookie });

  expect((await app.request("/api/jobs")).status).toBe(401);
  const post = (path: string, body?: unknown) =>
    app.request(path, { method: "POST", headers: bearer, body: body === undefined ? undefined : JSON.stringify(body) });
  expect((await post("/api/jobs", { kind: "nope", payload: {} })).status).toBe(422);
  const queued = await post("/api/jobs", { kind: "llm.run", payload: runPayload() });
  expect(queued.status).toBe(202);
  const created = jobContract.parse(await queued.json());
  expect(created.created_by).toBe("api");

  const list = jobList.parse(await (await app.request("/api/jobs", { headers: bearer })).json());
  expect(list.worker.queued).toBe(1);
  expect(list.jobs.map((entry) => entry.id)).toContain(created.id);
  expect((await app.request(`/api/jobs/${created.id}`, { headers: bearer })).status).toBe(200);
  expect((await app.request(`/api/jobs/${randomUUID()}`, { headers: bearer })).status).toBe(404);
  expect((await post(`/api/jobs/${created.id}/retry`)).status).toBe(409);
  expect((await post(`/api/jobs/${created.id}/cancel`)).status).toBe(200);
  const retried = await post(`/api/jobs/${created.id}/retry`);
  expect(retried.status).toBe(202);
  expect(jobContract.parse(await retried.json()).status).toBe("queued");
});

test.skipIf(!databaseUrl)("the worker runs an llm.run job: the result lands on the job, the call names the job", async () => {
  await drain();
  const fake = new FakeOpenAI();
  fake.replies = ["A short summary."];
  const deps = { db: db(), config, send: fake.send };
  expect(await processOne(deps)).toBe(false);
  const queued = await submit(db(), "dashboard", "llm.run", runPayload());
  expect(await processOne(deps)).toBe(true);

  const done = await getJob(db(), queued.id);
  expect(done).toMatchObject({ status: "succeeded", error: null, attempts: 1 });
  expect(done.result).toMatchObject({ text: "A short summary.", model: "gpt-test-mini", provider: "OpenAI" });
  const callIds = done.result!.call_ids as string[];
  const [call] = await db().select().from(calls).where(eq(calls.id, callIds[0]));
  expect(call).toMatchObject({ source: "job", job_id: queued.id, user_id: "dashboard", status: "ok" });

  // A run that fails is a failed job with the run's (safe) message.
  await submit(db(), "api", "llm.run", { ...runPayload(), provider_id: "missing" });
  expect(await processOne(deps)).toBe(true);
  const [failed] = (await db().select().from(jobs).where(eq(jobs.status, "failed")));
  expect(failed.error).toBe("Provider 'missing' not found.");
});

test.skipIf(!databaseUrl)("a job cancelled mid-run keeps its status and its result is dropped", async () => {
  await drain();
  const fake = new FakeOpenAI();
  let jobId = "";
  const slow: typeof fake.send = async (url, init) => {
    if (jobId) await cancelJob(db(), jobId);
    await Bun.sleep(150);
    return fake.send(url, init);
  };
  const queued = await submit(db(), "api", "llm.run", runPayload());
  jobId = queued.id;
  expect(await processOne({ db: db(), config, send: slow }, { heartbeatMs: 20 })).toBe(true);
  const after = await getJob(db(), queued.id);
  expect(after).toMatchObject({ status: "cancelled", result: null });
  // The request already sent finished and is on record: it may have been billed.
  expect((await db().select().from(calls).where(eq(calls.job_id, queued.id))).length).toBe(1);
});

test.skipIf(!databaseUrl)("serve reports in, works the queue and leaves on stop", async () => {
  await drain();
  await db().delete(workerHeartbeats);
  await checkSchema(db());
  const fake = new FakeOpenAI();
  const stop = new AbortController();
  const queued = await submit(db(), "api", "llm.run", runPayload());
  const serving = serve({ db: db(), config, send: fake.send }, stop.signal, 2, { heartbeatMs: 50, idleMs: 20 });
  for (let i = 0; i < 100 && (await getJob(db(), queued.id)).status !== "succeeded"; i++) await Bun.sleep(20);
  expect((await getJob(db(), queued.id)).status).toBe("succeeded");
  expect((await workerStatus(db())).workers).toBe(1);
  stop.abort();
  await serving;
  expect((await workerStatus(db())).workers).toBe(0);
});
