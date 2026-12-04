// Prompt versioning. A prompt has numbered versions: at most one `draft` (editable, autosaved),
// any number of `published` (immutable, digest-stamped) and `retired`. The prompt's
// `active_version_id` is what runs use by default; rolling back is pointing it at an older
// published version. Every call records the version id and digest.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { and, desc, eq, getTableColumns, max, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/mysql-core";
import { stamp, type Executor } from "../db";
import { conflict, notFound, unprocessable } from "../errors";
import { jsonSchema, OUTPUTS } from "../llm/outputs";
import { checkTemplate, placeholders } from "../llm/templates";
import { calls, prompts, promptVersions } from "../schema";
import { record, type ActorId } from "./audit";

/** SHA-256 of the version's text. It hashes the same bytes as the default template (compact
 * JSON, non-ASCII kept as is), so one prompt text has one digest in both templates. */
export const digest = (system: string, userTemplate: string) =>
  createHash("sha256").update(JSON.stringify({ system, user_template: userTemplate })).digest("hex");

export type PromptRow = typeof prompts.$inferSelect;
export type VersionRow = typeof promptVersions.$inferSelect;

type Body = { system: string; user_template: string; note: string };
export type PromptCreate = Body & { key: string; name: string; description: string };
export type PromptMeta = { name: string; description: string; revision: number };
export type DraftSave = Body & { revision: number };
export type Publish = { revision: number; note: string; activate: boolean };

/** mysql2's duplicate-key error, thrown as is or wrapped by Drizzle. */
function isDuplicate(error: unknown) {
  for (let e = error as { code?: string; cause?: unknown } | undefined; e; e = e.cause as typeof e) {
    if (e.code === "ER_DUP_ENTRY") return true;
  }
  return false;
}

function checkTemplates(...templates: string[]) {
  for (const template of templates) {
    const problem = checkTemplate(template);
    if (problem) throw unprocessable(problem);
  }
}

// Tables are named explicitly: Drizzle leaves columns unqualified in a single-table select.
const callCount = sql<number>`(select count(*) from ${calls} where ${calls}.prompt_version_id = ${promptVersions}.id)`
  .mapWith(Number);
const { draft_key: _draftKey, ...versionColumns } = getTableColumns(promptVersions);
/** A version as the API shows it: no `draft_key`, plus how many calls it made. */
const versionFields = { ...versionColumns, call_count: callCount };

export async function getPromptRow(db: Executor, key: string) {
  const [row] = await db.select().from(prompts).where(eq(prompts.key, key)).limit(1);
  if (!row) throw notFound(`Prompt '${key}' not found.`);
  return row;
}

/** The version a run uses: the one it names, or the prompt's active version. */
export async function versionForRun(db: Executor, key: string, versionId?: string | null): Promise<VersionRow> {
  if (versionId) {
    const [version] = await db.select().from(promptVersions)
      .where(and(eq(promptVersions.id, versionId), eq(promptVersions.prompt_key, key))).limit(1);
    if (!version) throw notFound("That prompt version doesn't exist.");
    return version;
  }
  const prompt = await getPromptRow(db, key);
  const [version] = prompt.active_version_id
    ? await db.select().from(promptVersions).where(eq(promptVersions.id, prompt.active_version_id)).limit(1)
    : [];
  if (!version) throw unprocessable(`Prompt '${key}' has no active version. Publish one.`);
  return version;
}

const countVersions = (status: "draft" | "published") => sql`(select count(*) from ${promptVersions} counted
  where counted.prompt_key = ${prompts}.${sql.identifier("key")} and counted.status ${sql.raw(status === "draft" ? "=" : "<>")} 'draft')`;

export async function listPrompts(db: Executor) {
  const active = alias(promptVersions, "active");
  const rows = await db.select({
    key: prompts.key,
    name: prompts.name,
    description: prompts.description,
    active_version_id: prompts.active_version_id,
    revision: prompts.revision,
    created_at: prompts.created_at,
    updated_at: prompts.updated_at,
    active_version: active.version,
    active_digest: active.digest,
    published_count: countVersions("published").mapWith(Number),
    has_draft: sql<boolean>`${countVersions("draft")} > 0`.mapWith((value) => Number(value) > 0),
  }).from(prompts)
    .leftJoin(active, eq(active.id, prompts.active_version_id))
    .orderBy(prompts.name);
  return rows.map((row) => ({ ...row, structured: Object.hasOwn(OUTPUTS, row.key) }));
}

/** The prompt with every version (newest first) and the number of calls each one made. */
export async function getPrompt(db: Executor, key: string) {
  const prompt = await getPromptRow(db, key);
  const versions = await db.select(versionFields).from(promptVersions)
    .where(eq(promptVersions.prompt_key, key)).orderBy(desc(promptVersions.version));
  const active = versions.find((version) => version.id === prompt.active_version_id);
  const output = Object.hasOwn(OUTPUTS, key) ? OUTPUTS[key] : null;
  return {
    ...prompt,
    active_version: active?.version ?? null,
    active_digest: active?.digest ?? null,
    published_count: versions.filter((version) => version.status !== "draft").length,
    has_draft: versions.some((version) => version.status === "draft"),
    versions,
    structured: output !== null,
    output_schema: output ? jsonSchema(output) : null,
  };
}

async function nextVersion(db: Executor, key: string) {
  const [row] = await db.select({ current: max(promptVersions.version) }).from(promptVersions)
    .where(eq(promptVersions.prompt_key, key));
  return (row?.current ?? 0) + 1;
}

async function insertVersion(db: Executor, key: string, fields: Body & {
  status: "draft" | "published";
  source: "ui" | "file";
  actor: ActorId;
}) {
  const id = randomUUID();
  const now = stamp();
  await db.insert(promptVersions).values({
    id,
    prompt_key: key,
    version: await nextVersion(db, key),
    status: fields.status,
    system: fields.system,
    user_template: fields.user_template,
    variables: placeholders(fields.system, fields.user_template),
    note: fields.note,
    source: fields.source,
    digest: digest(fields.system, fields.user_template),
    revision: 1,
    created_by: fields.actor,
    created_at: now,
    published_at: fields.status === "published" ? now : null,
  });
  return id;
}

/** A new prompt starts as a draft (v1): publish it before runs can use it. */
export async function create(db: Executor, actor: ActorId, body: PromptCreate) {
  checkTemplates(body.system, body.user_template);
  const now = stamp();
  try {
    await db.insert(prompts).values({
      key: body.key, name: body.name, description: body.description, active_version_id: null, revision: 1,
      created_at: now, updated_at: now,
    });
  } catch (error) {
    if (isDuplicate(error)) throw conflict(`Prompt key '${body.key}' is taken.`);
    throw error;
  }
  await insertVersion(db, body.key, {
    system: body.system, user_template: body.user_template, note: body.note || "Initial draft",
    status: "draft", source: "ui", actor,
  });
  await record(db, actor, `prompt:${body.key}`, "prompt.created");
  return getPrompt(db, body.key);
}

export async function updateMeta(db: Executor, key: string, body: PromptMeta) {
  const [result] = await db.update(prompts).set({
    name: body.name, description: body.description, revision: sql`${prompts.revision} + 1`, updated_at: stamp(),
  }).where(and(eq(prompts.key, key), eq(prompts.revision, body.revision)));
  if (!result.affectedRows) {
    await getPromptRow(db, key);
    throw conflict("The prompt changed. Reload and try again.");
  }
  return getPrompt(db, key);
}

async function draftOf(db: Executor, key: string) {
  const [row] = await db.select().from(promptVersions)
    .where(and(eq(promptVersions.prompt_key, key), eq(promptVersions.status, "draft"))).limit(1);
  return row;
}

/** A draft copied from `fromVersionId`, else the active version, else the newest one. */
export async function startDraft(db: Executor, actor: ActorId, key: string, fromVersionId?: string | null) {
  const prompt = await getPromptRow(db, key);
  if (await draftOf(db, key)) throw conflict("This prompt already has a draft.");
  const sourceId = fromVersionId || prompt.active_version_id;
  let [base] = sourceId
    ? await db.select().from(promptVersions)
      .where(and(eq(promptVersions.id, sourceId), eq(promptVersions.prompt_key, key))).limit(1)
    : [];
  if (!base) {
    [base] = await db.select().from(promptVersions).where(eq(promptVersions.prompt_key, key))
      .orderBy(desc(promptVersions.version)).limit(1);
  }
  if (!base) throw unprocessable("Nothing to copy from.");
  try {
    await insertVersion(db, key, {
      system: base.system, user_template: base.user_template, note: "", status: "draft", source: "ui", actor,
    });
  } catch (error) {
    // `draft_key` is unique: a concurrent request started the draft first.
    if (isDuplicate(error)) throw conflict("This prompt already has a draft.");
    throw error;
  }
  return getPrompt(db, key);
}

export async function saveDraft(db: Executor, key: string, body: DraftSave) {
  const draft = await draftOf(db, key);
  if (!draft) throw notFound("No draft to save. Start a new draft first.");
  checkTemplates(body.system, body.user_template);
  const [result] = await db.update(promptVersions).set({
    system: body.system,
    user_template: body.user_template,
    variables: placeholders(body.system, body.user_template),
    note: body.note,
    digest: digest(body.system, body.user_template),
    revision: sql`${promptVersions.revision} + 1`,
  }).where(and(
    eq(promptVersions.id, draft.id), eq(promptVersions.status, "draft"), eq(promptVersions.revision, body.revision),
  ));
  if (!result.affectedRows) throw conflict("The draft was changed elsewhere. Reload to continue.");
  const [saved] = await db.select(versionFields).from(promptVersions).where(eq(promptVersions.id, draft.id));
  return saved;
}

export async function discardDraft(db: Executor, actor: ActorId, key: string) {
  const draft = await draftOf(db, key);
  if (!draft) throw notFound("No draft to discard.");
  await db.delete(promptVersions).where(eq(promptVersions.id, draft.id));
  await record(db, actor, `prompt:${key}`, "prompt.draft_discarded");
}

/** Remove a prompt and its versions. Call history keeps the prompt key. A prompt that still
 * has `prompts/<key>.md` comes back on the next `make seed`. */
export async function deletePrompt(db: Executor, actor: ActorId, key: string) {
  await getPromptRow(db, key);
  const [result] = await db.delete(promptVersions).where(eq(promptVersions.prompt_key, key));
  await db.delete(prompts).where(eq(prompts.key, key));
  await record(db, actor, `prompt:${key}`, "prompt.deleted", { versions: result.affectedRows });
  return { key, versions: result.affectedRows };
}

async function activateVersion(db: Executor, key: string, versionId: string) {
  await db.update(prompts).set({
    active_version_id: versionId, revision: sql`${prompts.revision} + 1`, updated_at: stamp(),
  }).where(eq(prompts.key, key));
}

export async function publish(db: Executor, actor: ActorId, key: string, body: Publish) {
  const draft = await draftOf(db, key);
  if (!draft || draft.revision !== body.revision) {
    throw conflict("The draft changed or was already published. Reload first.");
  }
  checkTemplates(draft.system, draft.user_template);
  if (!draft.user_template.trim()) throw unprocessable("A published version needs a user template.");
  const stamped = digest(draft.system, draft.user_template);
  const [duplicate] = await db.select({ version: promptVersions.version }).from(promptVersions)
    .where(and(eq(promptVersions.prompt_key, key), eq(promptVersions.digest, stamped), ne(promptVersions.status, "draft")))
    .limit(1);
  if (duplicate) throw conflict(`Identical to v${duplicate.version}. Activate that version instead.`);
  await db.update(promptVersions).set({
    status: "published", digest: stamped, note: body.note || draft.note, published_at: stamp(),
    revision: sql`${promptVersions.revision} + 1`,
  }).where(eq(promptVersions.id, draft.id));
  if (body.activate) await activateVersion(db, key, draft.id);
  await record(db, actor, `prompt:${key}`, "prompt.published", {
    version: draft.version, digest: stamped, activated: body.activate,
  });
  return getPrompt(db, key);
}

/** Point runs at a published version: rolling back is activating an older one. */
export async function activate(db: Executor, actor: ActorId, key: string, versionId: string) {
  await getPromptRow(db, key);
  const [row] = await db.select({ version: promptVersions.version, status: promptVersions.status })
    .from(promptVersions).where(and(eq(promptVersions.id, versionId), eq(promptVersions.prompt_key, key))).limit(1);
  if (!row) throw notFound("Version not found.");
  if (row.status !== "published") throw unprocessable("Only published versions can be activated.");
  await activateVersion(db, key, versionId);
  await record(db, actor, `prompt:${key}`, "prompt.activated", { version: row.version });
  return getPrompt(db, key);
}

// ── prompts as code: backend/prompts/*.md ────────────────────────────────────

const FRONT = /^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/;
const SECTION = /<!--\s*(system|user)\s*-->/i;

/** "release-notes" → "Release Notes", like Python's str.title(). */
const title = (text: string) =>
  text.replaceAll("-", " ").replace(/\p{L}+/gu, (word) => word[0].toUpperCase() + word.slice(1).toLowerCase());

export type PromptFile = { key: string; name: string; description: string; system: string; user_template: string };

/** `---` front matter (key, name, description), then `<!-- system -->` and `<!-- user -->` sections. */
export function parsePromptFile(path: string): PromptFile {
  const file = basename(path);
  const stem = basename(path, extname(path));
  const match = FRONT.exec(readFileSync(path, "utf8"));
  if (!match) throw unprocessable(`${file}: missing --- frontmatter ---`);
  const meta: Record<string, string> = {};
  for (const line of match[1].split("\n")) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    meta[line.slice(0, colon).trim()] = line.slice(colon + 1).trim().replace(/^["']+|["']+$/g, "");
  }
  const sections: Record<string, string> = { system: "", user: "" };
  const parts = match[2].split(SECTION);
  for (let i = 1; i < parts.length; i += 2) sections[parts[i].toLowerCase()] = (parts[i + 1] ?? "").trim();
  if (!sections.user) throw unprocessable(`${file}: needs a <!-- user --> section`);
  for (const template of [sections.system, sections.user]) {
    const problem = checkTemplate(template);
    if (problem) throw unprocessable(`${file}: ${problem}`);
  }
  return {
    key: meta.key || stem,
    name: meta.name || title(stem),
    description: meta.description ?? "",
    system: sections.system,
    user_template: sections.user,
  };
}

/** A new prompt becomes v1, published and active; a changed file becomes a draft to review in
 * the dashboard. Returns one line per prompt it touched. */
export async function syncFiles(db: Executor, directory: string) {
  const report: string[] = [];
  if (!existsSync(directory) || !statSync(directory).isDirectory()) return report;
  const files = readdirSync(directory).filter((name) => name.endsWith(".md")).sort();
  for (const name of files) {
    const spec = parsePromptFile(join(directory, name));
    const { key } = spec;
    const note = `From ${name}`;
    const [existing] = await db.select({ key: prompts.key }).from(prompts).where(eq(prompts.key, key)).limit(1);
    if (!existing) {
      const now = stamp();
      await db.insert(prompts).values({
        key, name: spec.name, description: spec.description, active_version_id: null, revision: 1,
        created_at: now, updated_at: now,
      });
      const versionId = await insertVersion(db, key, {
        system: spec.system, user_template: spec.user_template, note, status: "published", source: "file", actor: null,
      });
      await activateVersion(db, key, versionId);
      report.push(`${key}: created v1`);
      continue;
    }
    const [known] = await db.select({ version: promptVersions.version }).from(promptVersions)
      .where(and(eq(promptVersions.prompt_key, key), eq(promptVersions.digest, digest(spec.system, spec.user_template))))
      .limit(1);
    if (known) continue;
    if (await draftOf(db, key)) {
      report.push(`${key}: file changed, but a draft exists — left alone`);
      continue;
    }
    await insertVersion(db, key, {
      system: spec.system, user_template: spec.user_template, note, status: "draft", source: "file", actor: null,
    });
    report.push(`${key}: file changed → new draft (publish it in the UI)`);
  }
  return report;
}
