// Provider credentials at rest: AES-256-GCM, with the owning row's id as associated data, so
// a ciphertext copied onto another row does not decrypt.
// Blob: base64url("v1" + nonce(12) + ciphertext + tag), the same layout as the default template.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { Config } from "./config";
import { ApiError } from "./errors";

const VERSION = new TextEncoder().encode("v1");
const LOCAL_KEY = fileURLToPath(new URL("../.data/encryption.key", import.meta.url));
const keys = new Map<string, Promise<CryptoKey>>();

type KeyConfig = Pick<Config, "encryptionKey" | "environment">;

/** A 32-byte key written as hex, base64url or base64 (padding optional). */
export function parseKey(raw: string): Uint8Array<ArrayBuffer> {
  const text = raw.trim();
  const candidates: Buffer[] = [];
  if (/^(?:[0-9a-f]{2})+$/i.test(text)) candidates.push(Buffer.from(text, "hex"));
  if (/^[A-Za-z0-9_-]+=*$/.test(text)) candidates.push(Buffer.from(text, "base64url"));
  if (/^[A-Za-z0-9+/]+=*$/.test(text)) candidates.push(Buffer.from(text, "base64"));
  const key = candidates.find((candidate) => candidate.length === 32);
  if (!key) throw new ApiError(500, "APP_ENCRYPTION_KEY must decode to exactly 32 bytes.");
  return new Uint8Array(key);
}

function rawKey(config: KeyConfig) {
  if (config.encryptionKey) return config.encryptionKey;
  if (config.environment === "production") throw new ApiError(500, "APP_ENCRYPTION_KEY is required in production.");
  // Development fallback: one key per checkout, never committed (backend/.data is ignored).
  if (!existsSync(LOCAL_KEY)) writeLocalKey(LOCAL_KEY);
  return readFileSync(LOCAL_KEY, "utf8");
}

/**
 * Create a fresh key file, private from its first byte: the directory 0700, the file 0600
 * when it is created (chmod only backs that up). If it is already there, another process
 * got there first: its key stays, and both read it.
 */
export function writeLocalKey(path: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(path, Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url"), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as { code?: unknown }).code === "EEXIST") return;
    throw error;
  }
  chmodSync(path, 0o600);
}

function cryptoKey(config: KeyConfig) {
  const raw = rawKey(config);
  let key = keys.get(raw);
  if (!key) {
    key = crypto.subtle.importKey("raw", parseKey(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
    keys.set(raw, key);
  }
  return key;
}

export async function encrypt(config: KeyConfig, plaintext: string, ownerId: string) {
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: new TextEncoder().encode(ownerId), tagLength: 128 },
    await cryptoKey(config),
    new TextEncoder().encode(plaintext),
  );
  return Buffer.concat([VERSION, nonce, new Uint8Array(sealed)]).toString("base64url");
}

export async function decrypt(config: KeyConfig, token: string, ownerId: string) {
  const key = await cryptoKey(config);
  try {
    const data = Buffer.from(token.replace(/=+$/, ""), "base64url");
    if (data.length < 14 || data[0] !== VERSION[0] || data[1] !== VERSION[1]) throw new Error("bad blob");
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: data.subarray(2, 14), additionalData: new TextEncoder().encode(ownerId), tagLength: 128 },
      key,
      data.subarray(14),
    );
    return new TextDecoder().decode(plain);
  } catch {
    throw new ApiError(500, "Stored credentials cannot be decrypted. Restore APP_ENCRYPTION_KEY.");
  }
}

/** "sk-proj-abc…wxyz" → "sk-••••wxyz". Never shows more than 7 characters. */
export function hint(value: string) {
  const text = value.trim();
  return text.length <= 10 ? "••••" : text.slice(0, 3) + "••••" + text.slice(-4);
}
