// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ModelPicker } from "./ModelPicker";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const MODELS = ["gpt-5.5", "gpt-5.6-luna", "gpt-6-astra", "gpt-6-luna", "o4-mini"];

async function type(input: HTMLInputElement, text: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    input.focus();
    setValue.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const options = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent ?? "");

it("narrows the models to the ones that match what is typed", async () => {
  await act(() => root.render(<ModelPicker label="Model" models={MODELS} value="gpt-6-luna" onValueChange={() => {}} />));
  const input = host.querySelector("input")!;
  await type(input, "luna");
  expect(options()).toEqual(["gpt-5.6-luna", "gpt-6-luna"]);
  await type(input, "ASTRA");
  expect(options()).toEqual(["gpt-6-astra"]);
});

it("keeps a model the provider stopped listing, and takes a typed id when it lists none", async () => {
  const picked: string[] = [];
  await act(() => root.render(<ModelPicker label="Model" models={MODELS} value="retired-1" onValueChange={(v) => picked.push(v)} />));
  await type(host.querySelector("input")!, "retired");
  expect(options()).toEqual(["retired-1"]);

  await act(() => root.render(<ModelPicker label="Model" models={[]} value="" onValueChange={(v) => picked.push(v)} />));
  const field = host.querySelector("input")!;
  expect(host.querySelector("label")?.textContent).toBe("Model");
  await type(field, "my-finetune");
  expect(picked.at(-1)).toBe("my-finetune");
});
