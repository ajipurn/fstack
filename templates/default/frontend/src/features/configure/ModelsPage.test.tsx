// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query";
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

const settle = () => act(async () => new Promise((r) => setTimeout(r, 50)));
/** The grid's own checkbox for a model's row (pui's DataGrid answers pointer presses). */
async function tick(name: string) {
  const box = host.querySelector<HTMLElement>(`[role="checkbox"][aria-label="Select ${name}"]`)!;
  await act(async () => {
    box.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    box.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
    box.click();
  });
}

it("deletes the ticked models with the grid's Delete, once confirmed, by catalog and model id", async () => {
  await render();
  expect(host.querySelector('button[aria-label="Delete"]')).toBeNull();
  await tick("Claude Test");
  await tick("GPT OSS 120B");
  await settle();
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Delete"]')!.click());
  await settle();
  expect(posted).toEqual([]); // nothing goes until it is confirmed
  const dialog = document.querySelector<HTMLElement>('[role="alertdialog"], [role="dialog"]')!;
  expect(dialog.textContent).toContain("Delete 2 models?");
  const confirm = [...dialog.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Delete models")!;
  await act(async () => confirm.click());
  await settle();
  expect(posted).toEqual([
    {
      url: "/api/models/delete",
      body: {
        models: [
          { catalog_id: "anthropic", model_id: "claude-test" },
          { catalog_id: "cloudflare-workers-ai", model_id: "@cf/openai/gpt-oss-120b" },
        ],
      },
    },
  ]);
});

it("draws the grid's skeleton rows while the catalog loads, not one block", async () => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
  await render();
  expect(host.querySelectorAll('[role="row"][aria-busy]').length).toBeGreaterThan(1);
});
