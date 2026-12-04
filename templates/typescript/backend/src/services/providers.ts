// Provider connections. Secrets are encrypted at rest and never returned.
import { randomUUID } from "node:crypto";
import { and, asc, eq, or, sql } from "drizzle-orm";
import type { Config } from "../config";
import type { ProbeResult, ProviderProbe, ProviderUpdate, ProviderWrite } from "../contracts";
import { decrypt, encrypt, hint } from "../crypto";
import { stamp, type Executor } from "../db";
import { conflict, notFound, unprocessable } from "../errors";
import { CallFailed, defaultCatalog, listModels, type ModelSpec, type ProviderFetch, type Secret } from "../llm/backends";
import { providers } from "../schema";
import { record, type ActorId } from "./audit";

export type ProviderRow = typeof providers.$inferSelect;

/** Fields whose change makes the last connection test stale. */
const CONNECTION_FIELDS = ["kind", "protocol", "base_url", "region"] as const;

/** The API's view: no secret (only whether one is set, and a hint), the catalog resolved. */
export function publicProvider(row: ProviderRow) {
  const { encrypted_secret: secret, ...rest } = row;
  return { ...rest, secret_configured: Boolean(secret), catalog_id: row.catalog_id || defaultCatalog(row.kind, row.base_url) };
}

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

export async function listProviders(db: Executor) {
  const rows = await db.select().from(providers).orderBy(asc(providers.name));
  return rows.map(publicProvider);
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

/** The secret a body brings, if any. Blank fields mean "keep the stored one". */
function packSecret(body: ProviderWrite): { secret: Secret; hint: string } | null {
  if (body.kind === "bedrock") {
    const { aws_access_key_id: keyId, aws_secret_access_key: secret } = body;
    if (!keyId && !secret) return null; // the default AWS credential chain
    if (!keyId || !secret) throw unprocessable("Enter both the AWS access key id and secret.");
    return { secret: { aws_access_key_id: keyId, aws_secret_access_key: secret }, hint: hint(keyId) };
  }
  return body.api_key ? { secret: { api_key: body.api_key }, hint: hint(body.api_key) } : null;
}

/**
 * A stored key is only ever sent to the endpoint it was saved for. Otherwise an edit (or a
 * connection test) could point it at another server and read it there.
 */
function keepSecretFor(row: ProviderRow, body: ProviderWrite) {
  if (row.encrypted_secret && (row.kind !== body.kind || row.base_url !== body.base_url)) {
    throw unprocessable("Re-enter the API key when changing the provider kind or base URL.");
  }
}

function duplicateName(error: unknown) {
  for (let cause = error; cause && typeof cause === "object"; cause = (cause as { cause?: unknown }).cause) {
    if ((cause as { code?: unknown }).code === "ER_DUP_ENTRY") return true;
  }
  return false;
}

const DUPLICATE = "A provider with this name already exists.";

export async function createProvider(db: Executor, config: Config, actor: ActorId, body: ProviderWrite) {
  const id = randomUUID();
  const packed = packSecret(body);
  const now = stamp();
  try {
    await db.insert(providers).values({
      id,
      name: body.name,
      kind: body.kind,
      protocol: body.protocol,
      base_url: body.base_url,
      region: body.region,
      catalog_id: body.catalog_id,
      models: body.models,
      encrypted_secret: packed ? await encrypt(config, JSON.stringify(packed.secret), id) : "",
      secret_hint: packed?.hint ?? "",
      enabled: body.enabled,
      revision: 1,
      created_at: now,
      updated_at: now,
    });
  } catch (error) {
    if (duplicateName(error)) throw conflict(DUPLICATE);
    throw error;
  }
  await record(db, actor, id, "provider.created", { name: body.name });
  return publicProvider(await getRow(db, id));
}

export async function updateProvider(db: Executor, config: Config, actor: ActorId, providerId: string, body: ProviderUpdate) {
  const row = await getRow(db, providerId);
  const stale = "Someone else changed this provider. Reload and try again.";
  if (row.revision !== body.revision) throw conflict(stale);
  const packed = packSecret(body);
  if (!packed) keepSecretFor(row, body);
  const changed = Boolean(packed) || CONNECTION_FIELDS.some((field) => row[field] !== body[field]);
  let result;
  try {
    [result] = await db.update(providers).set({
      name: body.name,
      kind: body.kind,
      protocol: body.protocol,
      base_url: body.base_url,
      region: body.region,
      catalog_id: body.catalog_id,
      models: body.models,
      encrypted_secret: packed ? await encrypt(config, JSON.stringify(packed.secret), providerId) : row.encrypted_secret,
      secret_hint: packed ? packed.hint : row.secret_hint,
      enabled: body.enabled,
      revision: sql`${providers.revision} + 1`,
      updated_at: stamp(),
      ...(changed ? { last_test_ok: null, last_tested_at: null } : {}),
    }).where(and(eq(providers.id, providerId), eq(providers.revision, body.revision)));
  } catch (error) {
    if (duplicateName(error)) throw conflict(DUPLICATE);
    throw error;
  }
  // Another save between our read and this write moved the revision on.
  if (result.affectedRows === 0) throw conflict(stale);
  await record(db, actor, providerId, "provider.updated", { connection_changed: changed });
  return publicProvider(await getRow(db, providerId));
}

/** Call history keeps the provider's name: calls don't reference the row. */
export async function deleteProvider(db: Executor, actor: ActorId, providerId: string) {
  await getRow(db, providerId);
  await db.delete(providers).where(eq(providers.id, providerId));
  await record(db, actor, providerId, "provider.deleted");
}

/**
 * The spec for testing a saved provider (with its stored key, unless one is typed in) or a
 * draft. Read in a short transaction; the provider is called outside it.
 */
export async function probeSpec(db: Executor, config: Config, body: ProviderProbe) {
  const stored = body.provider_id ? await getRow(db, body.provider_id) : null;
  const packed = packSecret(body);
  if (stored && !packed) keepSecretFor(stored, body);
  const secret = packed ? packed.secret : stored ? await secretFor(config, stored) : {};
  const spec = specFor(config, body, body.model, { temperature: null, maxTokens: 16, secret });
  return { spec, storedId: stored?.id ?? null };
}

/**
 * A connection test loads the model list: cheap, and it is what the pickers show. A Foundry
 * provider's list is its typed-in `deployments`, kept once the key works.
 */
export async function runProbe(spec: ModelSpec, deployments: readonly string[], send: ProviderFetch): Promise<ProbeResult> {
  try {
    const catalog = await listModels(spec, deployments, send);
    const count = catalog.models.length;
    const noun = catalog.deployments ? "deployment" : "model";
    const listed = count
      ? `${count} ${noun}${count === 1 ? "" : "s"}`
      : catalog.deployments ? "no deployments entered" : "no models listed";
    return { ok: true, latency_ms: catalog.latencyMs, message: `Connected · ${listed} · ${catalog.latencyMs} ms`, models: catalog.models };
  } catch (error) {
    if (error instanceof CallFailed) return { ok: false, latency_ms: error.latencyMs, message: error.message };
    throw error;
  }
}

/**
 * Record the test; a successful one also refreshes the cached model list. Neither is an edit
 * of the connection, so the revision stays (an editor opened before can still save).
 */
export async function saveProbe(db: Executor, actor: ActorId, providerId: string, result: ProbeResult) {
  await db.update(providers).set({
    last_tested_at: stamp(),
    last_test_ok: result.ok,
    last_test_ms: result.latency_ms,
    last_test_message: result.message.slice(0, 500),
    ...(result.ok ? { models: result.models ?? [] } : {}),
  }).where(eq(providers.id, providerId));
  await record(db, actor, providerId, "provider.tested", { ok: result.ok });
}
