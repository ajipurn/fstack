// Provider connections. Secrets are encrypted at rest and never returned.
import { eq, or } from "drizzle-orm";
import type { Config } from "../config";
import { decrypt } from "../crypto";
import type { Executor } from "../db";
import { notFound } from "../errors";
import type { ModelSpec, Secret } from "../llm/backends";
import { providers } from "../schema";

export type ProviderRow = typeof providers.$inferSelect;

export async function getRow(db: Executor, providerId: string) {
  const [row] = await db.select().from(providers).where(eq(providers.id, providerId)).limit(1);
  if (!row) throw notFound("Provider not found.");
  return row;
}

/** A provider by id or by its name (what application code usually knows). */
export async function findRow(db: Executor, ref: string) {
  const [row] = await db.select().from(providers).where(or(eq(providers.id, ref), eq(providers.name, ref))).limit(1);
  if (!row) throw notFound(`Provider '${ref}' not found.`);
  return row;
}

export async function secretFor(config: Config, row: Pick<ProviderRow, "id" | "encrypted_secret">): Promise<Secret> {
  if (!row.encrypted_secret) return {};
  return JSON.parse(await decrypt(config, row.encrypted_secret, row.id)) as Secret;
}

export function specFor(
  config: Config,
  row: Pick<ProviderRow, "kind" | "protocol" | "base_url" | "region">,
  model: string,
  options: { temperature: number | null; maxTokens: number | null; secret: Secret },
): ModelSpec {
  return {
    kind: row.kind,
    protocol: row.protocol,
    model,
    baseUrl: row.base_url,
    region: row.region,
    secret: options.secret,
    temperature: options.temperature,
    maxTokens: options.maxTokens,
    timeoutMs: config.llmTimeoutMs,
  };
}
