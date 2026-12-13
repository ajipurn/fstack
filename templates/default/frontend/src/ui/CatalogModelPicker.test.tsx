// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Provider } from "../lib/types";
import type { ModelRef } from "./catalogModels";
import { CatalogModelPicker } from "./CatalogModelPicker";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // Each provider's models, with no catalog facts: the picker goes by their ids.
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const listed = PROVIDERS.find((p) => url.includes(`/providers/${p.id}/`))?.models ?? [];
      return Response.json(listed.map((id) => ({ id, name: null, context: null, input: null, output: null, reasoning: false })));
    }),
  );
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const PROVIDERS = [
  { id: "a", name: "OpenAI", kind: "openai", base_url: "", enabled: true, models: ["gpt-test"] },
  { id: "b", name: "Local", kind: "openai", base_url: "http://localhost:11434/v1", enabled: true, models: ["llama-test"] },
] as Provider[];

async function pick(value: ModelRef, search: string, row: string) {
  const onValueChange = vi.fn();
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <CatalogModelPicker providers={PROVIDERS} value={value} onValueChange={onValueChange} />
      </QueryClientProvider>,
    ),
  );
  const pill = host.querySelector<HTMLButtonElement>("button[aria-haspopup]")!;
  await act(async () => {
    pill.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    pill.click();
  });
  const field = document.querySelector<HTMLInputElement>("input")!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(field, search);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const option = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"], [role="menuitem"]')].find((el) =>
    el.textContent?.includes(row),
  )!;
  await act(async () => option.click());
  await act(async () => new Promise((r) => setTimeout(r, 50)));
  return onValueChange;
}

it("moves to another provider when its model is picked", async () => {
  const onValueChange = await pick({ provider: "a", model: "gpt-test" }, "llama", "llama-test");
  expect(onValueChange).toHaveBeenCalledWith({ provider: "b", model: "llama-test" });
});

it("runs an id typed in on the chosen provider", async () => {
  const onValueChange = await pick({ provider: "b", model: "llama-test" }, "my-model:1", 'Use "my-model:1"');
  expect(onValueChange).toHaveBeenCalledWith({ provider: "b", model: "my-model:1" });
});
