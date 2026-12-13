/** Which service a provider runs on, read from its kind and URL. Workers AI, Microsoft
 *  Foundry and Bedrock Mantle are stored as "openai" or "anthropic" providers at their own
 *  URLs; anything else at another URL is an endpoint compatible with its kind. */
import type { ProviderKind } from "./types";

type Endpoint = { kind: ProviderKind; base_url: string };

// Bedrock Mantle is Bedrock's OpenAI-compatible endpoint, at bedrock-mantle.<region>.api.aws.
export const MANTLE_HOST = /^https:\/\/bedrock-mantle\.([a-z0-9-]+)\.api\.aws(?=\/|$)/;
export const isMantle = (p: Endpoint) => p.kind === "openai" && MANTLE_HOST.test(p.base_url);

// Cloudflare Workers AI is OpenAI-compatible at a URL that carries the account id.
export const WORKERS_AI_URL = /^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/([0-9a-f]{32})\/ai\/v1$/i;
export const isWorkersAi = (p: Endpoint) => p.kind === "openai" && WORKERS_AI_URL.test(p.base_url);

// Microsoft Foundry serves a resource's GPT and Foundry Models on its OpenAI v1 endpoint and
// Claude on its Anthropic endpoint.
export const FOUNDRY_OPENAI_URL = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)\.(?:openai\.azure\.com|services\.ai\.azure\.com)\/openai\/v1$/i;
export const FOUNDRY_CLAUDE_URL = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)\.services\.ai\.azure\.com\/anthropic$/i;
export const foundryMatch = (p: Endpoint) =>
  p.kind === "openai" ? p.base_url.match(FOUNDRY_OPENAI_URL) : p.kind === "anthropic" ? p.base_url.match(FOUNDRY_CLAUDE_URL) : null;
export const isFoundry = (p: Endpoint) => !!foundryMatch(p);

/** The vendor's own API: a blank URL (the SDK's default) or its documented host. */
const OWN_HOST: Partial<Record<ProviderKind, RegExp>> = {
  openai: /^https:\/\/api\.openai\.com(?=\/|$)/i,
  anthropic: /^https:\/\/api\.anthropic\.com(?=\/|$)/i,
};

export type Platform = "openai" | "anthropic" | "bedrock" | "gemini" | "workers-ai" | "foundry" | "compatible";

export function platformOf(p: Endpoint): Platform {
  if (p.kind === "bedrock" || isMantle(p)) return "bedrock";
  if (p.kind === "google") return "gemini";
  if (isWorkersAi(p)) return "workers-ai";
  if (isFoundry(p)) return "foundry";
  const own = OWN_HOST[p.kind];
  return !p.base_url.trim() || own?.test(p.base_url) ? p.kind : "compatible";
}
