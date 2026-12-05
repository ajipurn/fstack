// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ModelPicker } from "./inputs";

vi.mock("../lib/sound", () => ({ cues: {} }));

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

// The list is virtualized, so only its first rows are in the page; the screen reader's
// announcement counts them all.
const options = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent ?? "");
const announced = () => [...document.querySelectorAll("[aria-live]")].map((n) => n.textContent).join(" ").trim();

it("narrows the models to the ones that match what is typed", async () => {
  await act(() => root.render(<ModelPicker models={MODELS} value="gpt-6-luna" onChange={() => {}} aria-label="Model" />));
  const input = host.querySelector("input")!;
  await type(input, "luna");
  expect(announced()).toMatch(/2 options available\.$/);
  expect(options().every((id) => id.includes("luna"))).toBe(true);
  await type(input, "ASTRA");
  expect(announced()).toMatch(/1 option available\.$/);
  expect(options()).toEqual(["gpt-6-astra"]);
});
