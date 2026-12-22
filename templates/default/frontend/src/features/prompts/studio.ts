/** How a prompt's versions and runs map onto pui's Prompt studio. */
import type { PromptRunRequest, PromptRunStats, PromptVersion as StudioVersion } from "@/components/pui/blocks/prompt-studio/prompt-studio";
import type { PromptDetail, PromptVersion, RunInput, RunResult } from "../../lib/types";

/** The versions as the studio lists them, newest first. A retired version is read-only, like a published one. */
export function studioVersions(versions: PromptVersion[]): StudioVersion[] {
  return versions.map((v) => ({
    id: v.id,
    label: `v${v.version}`,
    status: v.status === "draft" ? "draft" : "published",
    // A draft's note fills the Publish form, so it stays as written, even empty.
    message: v.note || (v.status === "draft" ? "" : "No note"),
    author: { name: v.source === "file" ? "File" : v.created_by === "api" ? "API" : "Dashboard" },
    createdAt: v.published_at ?? v.created_at,
    system: v.system,
    user: v.user_template,
  }));
}

/** The version the studio opens: the one picked, else the draft, else the active one, else the newest. */
export function openVersion(prompt: PromptDetail, picked?: string): PromptVersion | undefined {
  const { versions } = prompt;
  return (
    versions.find((v) => v.id === picked) ??
    versions.find((v) => v.status === "draft") ??
    versions.find((v) => v.id === prompt.active_version_id) ??
    versions[0]
  );
}

/** A test run of the open version on the chosen provider and model. An empty field is left out, so
 * the API names it as missing instead of running the prompt with a blank. */
export function runInput(
  promptKey: string,
  request: PromptRunRequest,
  provider: string,
  model: string,
  effort: RunInput["reasoning_effort"] | null = null,
): RunInput {
  return {
    prompt_key: promptKey,
    prompt_version_id: request.versionId,
    provider_id: provider,
    model,
    variables: Object.fromEntries(Object.entries(request.values).filter(([, value]) => value !== "")),
    ...(effort ? { reasoning_effort: effort } : {}),
  };
}

/** The run's numbers as the API measured them. A model without a price keeps a null cost ("unpriced"). */
export function runStats(result: RunResult): PromptRunStats {
  return {
    latencyMs: result.latency_ms,
    inputTokens: result.usage.input_tokens,
    outputTokens: result.usage.output_tokens,
    cachedTokens: result.usage.cache_read_tokens,
    costUsd: result.cost_usd,
  };
}
