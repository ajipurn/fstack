// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query";
import { signIn } from "../../test/session";
import type { PromptDetail, PromptVersion, Provider, RunResult } from "../../lib/types";
import { PromptDetailPage } from "./PromptDetailPage";

type Call = { method: string; path: string; body?: unknown };
const api = vi.hoisted(() => ({ calls: [] as Call[], prompt: null as unknown, providers: [] as unknown[], result: null as unknown }));
vi.mock("../../lib/api", async (original) => ({
  ...(await original<typeof import("../../lib/api")>()),
  get: async (path: string) => {
    api.calls.push({ method: "GET", path });
    if (path === "/providers") return api.providers;
    // The model picker's facts for a provider's models: none known, so it goes by their ids.
    if (/^\/providers\/[^/]+\/models$/.test(path)) return [{ id: "gpt-test", name: null, context: null, input: null, output: null, reasoning: false }];
    return api.prompt;
  },
  put: async (path: string, body: { revision: number }) => {
    api.calls.push({ method: "PUT", path, body });
    return { ...draft, ...body, revision: body.revision + 1 };
  },
  post: async (path: string, body: unknown) => {
    api.calls.push({ method: "POST", path, body });
    return path === "/runs" ? api.result : api.prompt;
  },
  del: async (path: string) => {
    api.calls.push({ method: "DELETE", path });
  },
}));
vi.mock("../../lib/sound", () => ({ play: () => {} }));
vi.mock("../../lib/notify", () => ({ notify: { success: () => {}, error: () => {}, info: () => {} } }));

const base = {
  prompt_key: "summarize",
  variables: ["text"],
  source: "ui",
  digest: "ab".repeat(32),
  created_by: "dashboard",
  created_at: "2026-12-01T09:00:00+00:00",
  call_count: 4,
} satisfies Partial<PromptVersion>;
const published: PromptVersion = {
  ...base,
  id: "v1",
  version: 1,
  status: "published",
  system: "Be brief.",
  user_template: "Summarize {{text}}",
  note: "First cut",
  revision: 2,
  published_at: "2026-12-02T10:00:00+00:00",
};
const draft: PromptVersion = { ...published, id: "v2", version: 2, status: "draft", note: "", revision: 1, published_at: null, call_count: 0 };
const prompt: PromptDetail = {
  key: "summarize",
  name: "Summarize",
  used_by: [],
  description: "",
  active_version_id: "v1",
  active_version: 1,
  published_count: 1,
  has_draft: true,
  structured: false,
  revision: 1,
  updated_at: "2026-12-02T10:00:00+00:00",
  versions: [draft, published],
  output_schema: null,
};
const provider = { id: "p1", name: "OpenAI", kind: "openai", base_url: "", enabled: true, models: ["gpt-test"] } as Provider;
const result: RunResult = {
  prompt: "summarize",
  text: "Revenue grew.",
  data: null,
  usage: { input_tokens: 1200, output_tokens: 300, cache_read_tokens: 1000, cache_write_tokens: 0, total_tokens: 1500 },
  cost_usd: null,
  latency_ms: 1800,
  model: "gpt-test",
  provider: "OpenAI",
  prompt_version: 2,
  prompt_digest: "ab".repeat(32),
  attempts: 1,
  call_ids: ["c1"],
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem("fstack-starter:prompt-test", JSON.stringify({ provider: "p1", model: "gpt-test" }));
  Object.assign(api, { calls: [], prompt, providers: [provider], result });
  queryClient.clear();
  signIn();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

const settle = (ms = 30) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const render = () =>
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/prompts/summarize"]}>
          <Routes>
            <Route path="/prompts/:key" element={<PromptDetailPage />} />
            <Route path="/digests/:name" element={<p>Digest page</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );

/** Types at the end of the studio's editor, as the browser's beforeinput would. */
const type = (editor: Element, text: string) =>
  act(() => void editor.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: text, bubbles: true, cancelable: true })));

/** Fills a React-controlled input. */
const fill = (input: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

it("saves the draft as typed, then runs that text on the chosen model and shows the measured stats", async () => {
  await render();
  await settle();

  await type(host.querySelector('[role="textbox"][aria-label="User prompt"]')!, " for the board");
  const field = [...host.querySelectorAll("input")].find((input) => input.id.endsWith("-field-text"))!;
  await fill(field, "Q3 report");
  await act(() => (host.querySelector('button[aria-label="Run prompt"]') as HTMLButtonElement).click());
  await settle(600);

  const writes = api.calls.filter((call) => call.method !== "GET");
  expect(writes).toEqual([
    {
      method: "PUT",
      path: "/prompts/summarize/draft",
      body: { system: "Be brief.", user_template: "Summarize {{text}} for the board", note: "", revision: 1 },
    },
    {
      method: "POST",
      path: "/runs",
      body: { prompt_key: "summarize", prompt_version_id: "v2", provider_id: "p1", model: "gpt-test", variables: { text: "Q3 report" } },
    },
  ]);
  expect(host.textContent).toContain("Revenue grew.");
  expect(host.textContent).toContain("1,500 tokens · 1,000 cached · unpriced");
});

it("runs a published version as it is, without saving anything", async () => {
  await render();
  await settle();
  // Open v1 from the version menu.
  await act(() => (host.querySelector('button[aria-haspopup="dialog"][aria-label^="Version v2"]') as HTMLButtonElement).click());
  await act(() => (document.querySelector('[role="radio"]:nth-child(2)') as HTMLButtonElement).click());
  await act(() => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Open v1")!.click());
  expect(host.querySelector('[aria-label^="Version v1"]')).not.toBeNull();

  await act(() => (host.querySelector('button[aria-label="Run prompt"]') as HTMLButtonElement).click());
  await settle(600);

  expect(api.calls.filter((call) => call.method !== "GET")).toEqual([
    { method: "POST", path: "/runs", body: { prompt_key: "summarize", prompt_version_id: "v1", provider_id: "p1", model: "gpt-test", variables: {} } },
  ]);
});

const buttonNamed = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name)!;

it("publishes the draft at the revision its last autosave left, with the note and the promotion", async () => {
  await render();
  await settle();
  await type(host.querySelector('[role="textbox"][aria-label="User prompt"]')!, " for the board");
  await act(() => buttonNamed("Publish").click());
  const note = [...document.querySelectorAll("input")].find((input) => input.labels?.[0]?.textContent === "Change note")!;
  await fill(note, "Names the audience");
  await act(() => buttonNamed("Publish and promote").click());
  await settle(100);

  expect(api.calls.filter((call) => call.method !== "GET")).toEqual([
    { method: "PUT", path: "/prompts/summarize/draft", body: { system: "Be brief.", user_template: "Summarize {{text}} for the board", note: "", revision: 1 } },
    { method: "POST", path: "/prompts/summarize/draft/publish", body: { revision: 2, note: "Names the audience", activate: true } },
  ]);
});

it("asks before it discards the draft, and keeps it on Cancel", async () => {
  await render();
  await settle();
  const discard = async () => {
    await act(() => (host.querySelector('button[aria-label^="Version v2"]') as HTMLButtonElement).click());
    await act(() => buttonNamed("Discard draft").click());
  };

  await discard();
  expect(document.body.textContent).toContain("Discard draft v2?");
  await act(() => buttonNamed("Cancel").click());
  await settle();
  expect(api.calls.filter((call) => call.method === "DELETE")).toEqual([]);

  await discard();
  await act(() => [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((b) => b.textContent?.trim() === "Discard draft")!.click());
  await settle();
  expect(api.calls.filter((call) => call.method === "DELETE")).toEqual([{ method: "DELETE", path: "/prompts/summarize/draft" }]);
});

it("offers Delete on a prompt nothing runs on", async () => {
  await render();
  await settle();
  expect(buttonNamed("Delete prompt")).toBeDefined();
  expect(host.textContent).not.toContain("Used by");
});

it("shows what runs on the prompt, each a link to its page, in place of Delete", async () => {
  api.prompt = {
    ...prompt,
    used_by: [
      { label: "Nightly digest", href: "/digests/nightly" },
      { label: "Weekly digest", href: "/digests/weekly" },
    ],
  };
  await render();
  await settle();
  expect(buttonNamed("Delete prompt")).toBeUndefined();
  const line = [...host.querySelectorAll("p")].find((p) => p.textContent?.startsWith("Used by"))!;
  expect(line.textContent).toBe("Used by Nightly digest, Weekly digest");
  const links = [...line.querySelectorAll("a")];
  expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
    ["Nightly digest", "/digests/nightly"],
    ["Weekly digest", "/digests/weekly"],
  ]);
  await act(() => links[0].click());
  expect(host.textContent).toContain("Digest page");
});
