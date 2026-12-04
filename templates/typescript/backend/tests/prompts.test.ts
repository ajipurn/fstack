// Prompts against MySQL (set TEST_DATABASE_URL): files, drafts, publishing, activation and runs.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { createApp } from "../src/app";
import { readConfig } from "../src/config";
import { auditEvent, loginResult, promptDetail, promptSummary, promptVersion, runResult } from "../src/contracts";
import { encrypt, hint } from "../src/crypto";
import { connectMySQL, ensureDatabase, openDatabase, stamp } from "../src/db";
import { placeholders } from "../src/llm/templates";
import { digest, parsePromptFile, syncFiles } from "../src/services/prompts";
import { calls, promptVersions, providers } from "../src/schema";
import { FakeOpenAI, PROVIDER_KEY } from "./fixtures";

const FILES = fileURLToPath(new URL("./prompts", import.meta.url));
const databaseUrl = process.env.TEST_DATABASE_URL;
const schema = "fstack_test_" + randomUUID().replaceAll("-", "");
const accessKey = "integration-example-access-key-32-characters";
const origin = "http://localhost:5710";
const config = readConfig({
  APP_ACCESS_KEY: accessKey,
  APP_ENVIRONMENT: "test",
  APP_ALLOWED_ORIGINS: origin,
  APP_ENCRYPTION_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url"),
  APP_LLM_TIMEOUT_SECONDS: "5",
});

test("digests match the default template's byte for byte", () => {
  // python3: hashlib.sha256(json.dumps({"system": s, "user_template": u}, ensure_ascii=False,
  //          separators=(",", ":")).encode()).hexdigest()
  expect(digest("S", "Hi {{name}}")).toBe("efe4deea2199893bf659846d7a4567d490ff2cdf84f80580d28dd8d822735d3c");
  expect(digest("Résumé — “quoted” \\ / \t\n\u0001 ✓ 日本  ", "{{text}}"))
    .toBe("6fca50365c0a839d8c45298afaf451adb43dd8a5b817ad19da95bb6de79b3e24");
});

test("prompt files have front matter and system/user sections", () => {
  const spec = parsePromptFile(join(FILES, "summarize.md"));
  expect(spec).toMatchObject({ key: "summarize", name: "Summarize" });
  expect(spec.system.startsWith("You are a precise analyst.")).toBe(true);
  expect(placeholders(spec.system, spec.user_template)).toEqual(["audience", "text"]);

  const dir = mkdtempSync(join(tmpdir(), "fstack-prompts-"));
  try {
    writeFileSync(join(dir, "release-notes.md"), "---\nkey:\n---\n<!-- user -->\n{{text}}\n");
    expect(parsePromptFile(join(dir, "release-notes.md"))).toMatchObject({
      key: "release-notes", name: "Release Notes", description: "", system: "", user_template: "{{text}}",
    });
    writeFileSync(join(dir, "bare.md"), "<!-- user -->\nHi");
    expect(() => parsePromptFile(join(dir, "bare.md"))).toThrow("bare.md: missing --- frontmatter ---");
    writeFileSync(join(dir, "nouser.md"), "---\nname: x\n---\n<!-- system -->\nHi\n");
    expect(() => parsePromptFile(join(dir, "nouser.md"))).toThrow("needs a <!-- user --> section");
    writeFileSync(join(dir, "braces.md"), "---\nname: x\n---\n<!-- user -->\n{{ Bad Name }}\n");
    expect(() => parsePromptFile(join(dir, "braces.md"))).toThrow("Placeholders must look like");
  } finally {
    rmSync(dir, { recursive: true });
  }
});

let admin: Awaited<ReturnType<typeof connectMySQL>> | undefined;
let database: ReturnType<typeof openDatabase> | undefined;
let created = false;
beforeAll(async () => {
  if (!databaseUrl) return;
  const url = new URL(databaseUrl);
  url.pathname = "/";
  admin = await connectMySQL(url.href);
  url.pathname = "/" + schema;
  created = await ensureDatabase(url.href);
  const connection = await connectMySQL(url.href);
  try {
    await migrate(drizzle(connection), {
      migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
      migrationsTable: "fstack_ts_migrations",
    });
  } finally {
    await connection.end();
  }
  database = openDatabase(url.href);
  expect(await database.db.transaction((tx) => syncFiles(tx, FILES))).toEqual([
    "rewrite: created v1",
    "summarize: created v1",
  ]);
});
afterAll(async () => {
  await database?.close();
  if (created) await admin?.query("DROP DATABASE `" + schema + "`");
  await admin?.end();
});

const db = () => database!.db;

/** A signed-in dashboard client: JSON requests with the session cookie and CSRF token. */
async function signIn(send = new FakeOpenAI().send) {
  const app = createApp(db(), config, send);
  const login = await app.request("/api/auth/login", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify({ key: accessKey }),
  });
  const headers = {
    Cookie: login.headers.get("Set-Cookie")!.split(";")[0],
    "X-CSRF-Token": loginResult.parse(await login.json()).csrf_token,
    "Content-Type": "application/json",
  };
  const call = (method: string) => (path: string, payload?: unknown) =>
    app.request("/api/prompts" + path, { method, headers, body: payload === undefined ? undefined : JSON.stringify(payload) });
  return { app, headers, get: call("GET"), post: call("POST"), put: call("PUT"), del: call("DELETE") };
}

const detail = async (response: Response) => {
  expect(response.status).toBeLessThan(300);
  return promptDetail.parse(await response.json());
};

test.skipIf(!databaseUrl)("a prompt file becomes v1, published and active; an unchanged file does nothing", async () => {
  const api = await signIn();
  const prompt = await detail(await api.get("/summarize"));
  const active = prompt.versions.find((version) => version.id === prompt.active_version_id)!;
  expect(active).toMatchObject({ version: 1, status: "published", source: "file", note: "From summarize.md", call_count: 0 });
  expect(active.variables).toEqual(["audience", "text"]);
  expect(active.digest).toHaveLength(64);
  expect(prompt).toMatchObject({ active_version: 1, published_count: 1, has_draft: false, structured: false });
  expect(await db().transaction((tx) => syncFiles(tx, FILES))).toEqual([]);

  const list = (await (await api.get("")).json() as unknown[]).map((row) => promptSummary.parse(row));
  expect(list.map((row) => row.key)).toEqual(["rewrite", "summarize"]);
  expect(list[1]).toMatchObject({ active_version: 1, active_digest: active.digest, published_count: 1, has_draft: false });
});

test.skipIf(!databaseUrl)("a changed file becomes a draft, and is left alone while one exists", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fstack-prompts-"));
  const api = await signIn();
  try {
    cpSync(FILES, dir, { recursive: true });
    const path = join(dir, "summarize.md");
    writeFileSync(path, readFileSync(path, "utf8").replace("Summarize the following", "Condense the following"));
    expect(await db().transaction((tx) => syncFiles(tx, dir))).toEqual([
      "summarize: file changed → new draft (publish it in the UI)",
    ]);
    writeFileSync(path, readFileSync(path, "utf8").replace("Condense", "Shorten"));
    expect(await db().transaction((tx) => syncFiles(tx, dir))).toEqual([
      "summarize: file changed, but a draft exists — left alone",
    ]);
    const prompt = await detail(await api.get("/summarize"));
    expect(prompt.versions[0]).toMatchObject({ version: 2, status: "draft", source: "file" });
    expect(prompt.has_draft).toBe(true);
    expect(prompt.active_version).toBe(1);
  } finally {
    rmSync(dir, { recursive: true });
    expect((await api.del("/summarize/draft")).status).toBe(204);
  }
  expect((await api.del("/summarize/draft")).status).toBe(404);
});

test.skipIf(!databaseUrl)("drafts publish, activate and roll back; one draft per prompt", async () => {
  const api = await signIn();
  const draft = await detail(await api.post("/rewrite/draft", {}));
  expect(draft.versions[0]).toMatchObject({ status: "draft", version: 2 });
  expect((await api.post("/rewrite/draft", {})).status).toBe(409);
  // The draft_key column makes the second draft a duplicate in MySQL too.
  const [copy] = await db().select().from(promptVersions).where(eq(promptVersions.id, draft.versions[0].id));
  const { draft_key: _, ...row } = copy;
  await expect(Promise.resolve(db().insert(promptVersions).values({ ...row, id: randomUUID(), version: 99 }))).rejects.toThrow();

  const saved = await api.put("/rewrite/draft", { system: "Be terse.", user_template: "{{tone}}: {{text}}", revision: 1 });
  expect(saved.status).toBe(200);
  expect(promptVersion.parse(await saved.json())).toMatchObject({ revision: 2, variables: ["tone", "text"] });
  const stale = await api.put("/rewrite/draft", { system: "x", user_template: "{{text}}", revision: 1 });
  expect(stale.status).toBe(409);
  expect(await stale.json()).toEqual({ detail: "The draft was changed elsewhere. Reload to continue." });

  const published = await detail(await api.post("/rewrite/draft/publish", { revision: 2, note: "terser" }));
  const [v2, v1] = published.versions;
  expect(v2).toMatchObject({ version: 2, status: "published", note: "terser", digest: digest("Be terse.", "{{tone}}: {{text}}") });
  expect(v2.published_at).not.toBeNull();
  expect(published.active_version_id).toBe(v2.id);

  const rolled = await detail(await api.post("/rewrite/activate", { version_id: v1.id }));
  expect(rolled.active_version_id).toBe(v1.id);
  expect((await api.post("/rewrite/activate", { version_id: randomUUID() })).status).toBe(404);
  await detail(await api.post("/rewrite/draft", { from_version_id: v2.id }));
  const fresh = await detail(await api.get("/rewrite"));
  expect(fresh.versions[0]).toMatchObject({ status: "draft", system: "Be terse." });
  const notPublished = await api.post("/rewrite/activate", { version_id: fresh.versions[0].id });
  expect(notPublished.status).toBe(422);
  expect((await api.del("/rewrite/draft")).status).toBe(204);

  const history = (await (await api.get("/rewrite/history")).json() as unknown[]).map((row) => auditEvent.parse(row));
  expect(history.map((event) => event.action)).toEqual(
    expect.arrayContaining(["prompt.published", "prompt.activated", "prompt.draft_discarded"]),
  );
  expect(history.find((event) => event.action === "prompt.published")).toMatchObject({
    actor: "dashboard", entity_id: "prompt:rewrite", detail: { version: 2, activated: true },
  });
});

test.skipIf(!databaseUrl)("publishing a version identical to an earlier one is refused", async () => {
  const api = await signIn();
  await detail(await api.post("/summarize/draft", {}));
  const response = await api.post("/summarize/draft/publish", { revision: 1 });
  expect(response.status).toBe(409);
  expect((await response.json() as { detail: string }).detail).toBe("Identical to v1. Activate that version instead.");
  expect((await api.post("/summarize/draft/publish", { revision: 7 })).status).toBe(409);
  expect((await api.del("/summarize/draft")).status).toBe(204);
});

test.skipIf(!databaseUrl)("placeholders must be {{lowercase_names}}", async () => {
  const api = await signIn();
  await detail(await api.post("/summarize/draft", {}));
  const response = await api.put("/summarize/draft", { system: "{{ Bad Name }}", user_template: "{{text}}", revision: 1 });
  expect(response.status).toBe(422);
  expect((await response.json() as { detail: string }).detail).toContain("Placeholders must look like {{variable_name}}");
  expect((await api.put("/summarize/draft", { user_template: "   ", revision: 1 })).status).toBe(400);
  expect((await api.del("/summarize/draft")).status).toBe(204);
  const created = await api.post("", { key: "broken", name: "Broken", user_template: "{{x" });
  expect(created.status).toBe(422);
});

test.skipIf(!databaseUrl)("created prompts start as a draft, then run once published", async () => {
  const fake = new FakeOpenAI();
  const api = await signIn(fake.send);
  const body = { key: "greet", name: "Greet", system: "Greet {{name}}.", user_template: "Say hi to {{name}}." };
  const created = await api.post("", body);
  expect(created.status).toBe(201);
  const prompt = promptDetail.parse(await created.json());
  expect(prompt).toMatchObject({ key: "greet", active_version_id: null, has_draft: true, published_count: 0, revision: 1 });
  expect(prompt.versions[0]).toMatchObject({ version: 1, status: "draft", note: "Initial draft", created_by: "dashboard" });
  expect((await api.post("", body)).status).toBe(409);
  expect((await api.post("", { ...body, key: "Bad Key" })).status).toBe(400);

  const renamed = await detail(await api.put("/greet", { name: "Greeter", description: "Says hi.", revision: 1 }));
  expect(renamed).toMatchObject({ name: "Greeter", description: "Says hi.", revision: 2 });
  expect((await api.put("/greet", { name: "Stale", revision: 1 })).status).toBe(409);
  expect((await api.put("/missing", { name: "Nope", revision: 1 })).status).toBe(404);

  const id = randomUUID();
  const now = stamp();
  await db().insert(providers).values({
    id, name: "Prompts test", kind: "openai", base_url: "https://api.openai.test/v1", catalog_id: "openai",
    models: ["gpt-test-mini"], encrypted_secret: await encrypt(config, JSON.stringify({ api_key: PROVIDER_KEY }), id),
    secret_hint: hint(PROVIDER_KEY), created_at: now, updated_at: now,
  });
  const run = (extra: Record<string, unknown> = {}) => api.app.request("/api/runs", {
    method: "POST", headers: api.headers,
    body: JSON.stringify({ prompt_key: "greet", variables: { name: "Ada" }, provider_id: id, model: "gpt-test-mini", ...extra }),
  });
  expect((await run()).status).toBe(422); // no active version yet

  const published = await detail(await api.post("/greet/draft/publish", { revision: 1, note: "first" }));
  expect(published).toMatchObject({ active_version: 1, has_draft: false, published_count: 1 });
  const response = await run();
  expect(response.status).toBe(200);
  const result = runResult.parse(await response.json());
  expect(result).toMatchObject({ prompt: "greet", prompt_version: 1, prompt_digest: digest("Greet {{name}}.", "Say hi to {{name}}.") });
  expect(fake.requests[0].messages).toEqual([
    { role: "system", content: "Greet Ada." },
    { role: "user", content: "Say hi to Ada." },
  ]);
  const [call] = await db().select().from(calls).where(eq(calls.id, result.call_ids[0]));
  expect(call.prompt_version_id).toBe(published.versions[0].id);
  expect((await detail(await api.get("/greet"))).versions[0].call_count).toBe(1);

  expect((await api.del("/greet")).status).toBe(204);
  expect((await api.get("/greet")).status).toBe(404);
  expect((await api.del("/greet")).status).toBe(404);
  const [kept] = await db().select().from(calls).where(eq(calls.id, result.call_ids[0]));
  expect(kept.prompt_key).toBe("greet");
});

test.skipIf(!databaseUrl)("writes need the CSRF token; reads work with the API key", async () => {
  const api = await signIn();
  const cookieOnly = { Cookie: api.headers.Cookie, "Content-Type": "application/json" };
  expect((await api.app.request("/api/prompts/rewrite/draft", { method: "POST", headers: cookieOnly, body: "{}" })).status).toBe(403);
  expect((await api.app.request("/api/prompts", { headers: { Authorization: "Bearer " + accessKey } })).status).toBe(200);
  expect((await api.app.request("/api/prompts")).status).toBe(401);
});
