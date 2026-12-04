// Prompt lookups runs need. Versions: at most one `draft`, any number of `published`
// (immutable, digest-stamped) and `retired`; the prompt's `active_version_id` is what runs use.
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Executor } from "../db";
import { notFound, unprocessable } from "../errors";
import { prompts, promptVersions } from "../schema";

/** SHA-256 of the version's text: calls record it, so a result can be traced to its exact prompt. */
export const digest = (system: string, userTemplate: string) =>
  createHash("sha256").update(JSON.stringify({ system, user_template: userTemplate })).digest("hex");

export type PromptRow = typeof prompts.$inferSelect;
export type VersionRow = typeof promptVersions.$inferSelect;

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
