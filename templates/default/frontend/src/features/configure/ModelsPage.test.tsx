// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query";
import { signIn } from "../../test/session";
import type { CatalogModel } from "../../lib/types";
import { ModelsPage } from "./ModelsPage";

vi.mock("../../lib/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const model = (catalog_id: string, model_id: string, name: string): CatalogModel => ({
  catalog_id,
  model_id,
  name,
  input: 1,
  output: 2,
  cache_read: null,
  cache_write: null,
  context_limit: null,
  output_limit: null,
  reasoning: false,
  unit_rates: {},
  source: "models.dev",
  updated_at: "2026-12-01T00:00:00Z",
});

const MODELS = [
  model("anthropic", "claude-test", "Claude Test"),
  model("cloudflare-workers-ai", "@cf/openai/gpt-oss-120b", "GPT OSS 120B"),
  model("openai", "gpt-test-mini", "GPT Test Mini"),
];

let host: HTMLDivElement;
let root: Root;
let posted: { url: string; body: unknown }[];

beforeEach(() => {
  signIn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  posted = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        posted.push({ url, body });
        return Response.json({ deleted: body.models.length });
      }
      return Response.json({ summary: { models: 3, catalogs: 3, updated_at: null, deleted: 0 }, catalogs: [], models: MODELS });
    }),
  );
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  queryClient.clear();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function render() {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <ModelsPage />
      </QueryClientProvider>,
    ),
  );
  await act(async () => new Promise((r) => setTimeout(r, 50)));
}

const row = (name: string) => [...host.querySelectorAll<HTMLElement>("tbody tr[data-key]")].find((tr) => tr.textContent?.includes(name))!;
const settle = () => act(async () => new Promise((r) => setTimeout(r, 50)));
/** The confirmation's own button, once nothing has been posted yet. */
async function confirm(title: string, label: string) {
  expect(posted).toEqual([]); // nothing goes until it is confirmed
  const dialog = document.querySelector<HTMLElement>('[role="alertdialog"], [role="dialog"]')!;
  expect(dialog.textContent).toContain(title);
  await act(async () => [...dialog.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!.click());
  await settle();
}

it("deletes a model with its row's own button, once confirmed", async () => {
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Delete GPT OSS 120B"]')!.click());
  await settle();
  await confirm("Delete GPT OSS 120B?", "Delete model");
  expect(posted).toEqual([
    { url: "/api/models/delete", body: { models: [{ catalog_id: "cloudflare-workers-ai", model_id: "@cf/openai/gpt-oss-120b" }] } },
  ]);
});

it("ticks a range with shift-click, and deletes every ticked model from the toolbar once confirmed", async () => {
  await render();
  expect(document.querySelector(".selection-dock")?.textContent ?? "").not.toContain("Delete");
  await act(async () => row("Claude Test").querySelector("td")!.click());
  await act(async () => row("GPT Test Mini").querySelector("td")!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })));
  await settle();
  expect(host.querySelectorAll("tbody tr[data-selected]")).toHaveLength(3);
  const toolbar = document.querySelector<HTMLElement>(".selection-dock")!;
  await act(async () => [...toolbar.querySelectorAll("button")].find((b) => b.textContent?.includes("Delete"))!.click());
  await settle();
  await confirm("Delete 3 models?", "Delete models");
  expect(posted).toHaveLength(1);
  expect(posted[0].body).toEqual({
    models: [
      { catalog_id: "anthropic", model_id: "claude-test" },
      { catalog_id: "cloudflare-workers-ai", model_id: "@cf/openai/gpt-oss-120b" },
      { catalog_id: "openai", model_id: "gpt-test-mini" },
    ],
  });
  expect(host.querySelectorAll("tbody tr[data-selected]")).toHaveLength(0);
});

it("draws skeleton rows while the catalog loads, not one block", async () => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
  await render();
  expect(host.querySelectorAll("tbody tr[data-skeleton]").length).toBeGreaterThan(1);
});
