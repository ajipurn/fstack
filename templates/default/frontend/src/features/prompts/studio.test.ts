import { expect, it } from "vitest";
import type { PromptDetail, PromptVersion, RunResult } from "../../lib/types";
import { openVersion, runInput, runStats, studioVersions } from "./studio";

const version = (over: Partial<PromptVersion>): PromptVersion => ({
  id: "v1",
  prompt_key: "summarize",
  version: 1,
  status: "published",
  system: "Be brief.",
  user_template: "Summarize {{text}}",
  variables: ["text"],
  note: "",
  source: "ui",
  digest: "d".repeat(64),
  revision: 2,
  created_by: "dashboard",
  created_at: "2026-12-01T09:00:00+00:00",
  published_at: "2026-12-02T10:00:00+00:00",
  call_count: 0,
  ...over,
});

const prompt = (versions: PromptVersion[], active: string | null): PromptDetail => ({
  key: "summarize",
  name: "Summarize",
  used_by: [],
  description: "",
  active_version_id: active,
  active_version: null,
  published_count: 0,
  has_draft: false,
  structured: false,
  revision: 1,
  updated_at: "2026-12-02T10:00:00+00:00",
  versions,
  output_schema: null,
});

it("lists every version for the studio: drafts editable, published and retired ones read-only", () => {
  const draft = version({ id: "d", version: 3, status: "draft", note: "", system: "S3", user_template: "U3", published_at: null });
  const published = version({ id: "p", version: 2, note: "Tighter dates", created_by: "api" });
  const retired = version({ id: "r", version: 1, status: "retired", source: "file", created_by: null });

  expect(studioVersions([draft, published, retired])).toEqual([
    { id: "d", label: "v3", status: "draft", message: "", author: { name: "Dashboard" }, createdAt: "2026-12-01T09:00:00+00:00", system: "S3", user: "U3" },
    {
      id: "p",
      label: "v2",
      status: "published",
      message: "Tighter dates",
      author: { name: "API" },
      createdAt: "2026-12-02T10:00:00+00:00",
      system: "Be brief.",
      user: "Summarize {{text}}",
    },
    {
      id: "r",
      label: "v1",
      status: "published",
      message: "No note",
      author: { name: "File" },
      createdAt: "2026-12-02T10:00:00+00:00",
      system: "Be brief.",
      user: "Summarize {{text}}",
    },
  ]);
});

it("opens the version picked, else the draft, else the active one, else the newest", () => {
  const draft = version({ id: "d", version: 3, status: "draft" });
  const v2 = version({ id: "v2", version: 2 });
  const v1 = version({ id: "v1", version: 1 });

  expect(openVersion(prompt([draft, v2, v1], "v1"), "v2")?.id).toBe("v2");
  expect(openVersion(prompt([draft, v2, v1], "v1"), "discarded")?.id).toBe("d");
  expect(openVersion(prompt([v2, v1], "v1"))?.id).toBe("v1");
  expect(openVersion(prompt([v2, v1], null))?.id).toBe("v2");
  expect(openVersion(prompt([], null))).toBeUndefined();
});

it("runs the open version on the chosen provider and model, leaving empty fields for the API to name", () => {
  const request = {
    template: { system: "Be brief.", user: "Summarize {{text}} for {{audience}}" },
    rendered: { system: "Be brief.", user: "Summarize Q3 for {{audience}}" },
    values: { text: "Q3", audience: "", stale: "kept" },
    versionId: "d",
  };

  expect(runInput("summarize", request, "prov-1", "gpt-5.4-mini")).toEqual({
    prompt_key: "summarize",
    prompt_version_id: "d",
    provider_id: "prov-1",
    model: "gpt-5.4-mini",
    variables: { text: "Q3", stale: "kept" },
  });
});

it("reports the run's measured latency, tokens and cost, and keeps an unpriced model's cost null", () => {
  const result: RunResult = {
    prompt: "summarize",
    text: "Revenue grew.",
    data: null,
    usage: { input_tokens: 1200, output_tokens: 300, cache_read_tokens: 1000, cache_write_tokens: 0, total_tokens: 1500 },
    cost_usd: 0.0009,
    latency_ms: 1840,
    model: "gpt-5.4-mini",
    provider: "OpenAI",
    prompt_version: 3,
    prompt_digest: "d".repeat(64),
    attempts: 1,
    call_ids: ["c1"],
  };

  expect(runStats(result)).toEqual({ latencyMs: 1840, inputTokens: 1200, outputTokens: 300, cachedTokens: 1000, costUsd: 0.0009 });
  expect(runStats({ ...result, cost_usd: null }).costUsd).toBeNull();
});
