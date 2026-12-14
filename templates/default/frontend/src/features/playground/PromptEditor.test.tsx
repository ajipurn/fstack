// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PromptEditor } from "./PromptEditor";
import type { ChatSettings } from "./settings";

let root: Root;
const update = vi.fn();
const saved: ChatSettings = {
  system: "Be concise.",
  version: { id: "v1", key: "summary", version: 1 },
  examples: [{ id: "e1", role: "user", content: "Hi" }],
  tools: [],
  variables: {},
  declared: [],
  temperature: "",
  maxTokens: "",
  retries: "",
};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<PromptEditor saved={saved} update={update} variables={[]} />));
});

afterEach(async () => {
  await act(() => root.unmount());
  document.body.innerHTML = "";
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const click = async (name: string) => {
  const button = [...document.querySelectorAll("button")].find(
    (b) => b.getAttribute("aria-label") === name || b.textContent?.trim() === name,
  )!;
  await act(async () => button.click());
};

const type = async (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const proto = input instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

it("keeps prompt attribution until an edited draft is applied", async () => {
  await click("Expand system message");
  const input = document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!;
  expect(input.value).toBe(saved.system);
  await type(input, "New instructions");
  expect(update).not.toHaveBeenCalled();
  await click("Apply");
  expect(update).toHaveBeenCalledWith({ system: "New instructions", version: null });
});

it("adds an example turn that answers the last one, and deletes one", async () => {
  await click("Add message");
  expect(update).toHaveBeenLastCalledWith({
    examples: [saved.examples[0], { id: expect.any(String), role: "assistant", content: "" }],
  });
  await click("Delete example 1");
  expect(update).toHaveBeenLastCalledWith({ examples: [] });
});

it("adds a variable by name, and refuses a name it can't use", async () => {
  const input = document.querySelector<HTMLInputElement>('input[placeholder="name"]')!;
  const add = () => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Add")!;
  await type(input, "Customer Name");
  expect(document.body.textContent).toContain("Lowercase letters, digits and _");
  expect(add().disabled).toBe(true);
  await type(input, "customer");
  await click("Add");
  expect(update).toHaveBeenLastCalledWith({ declared: ["customer"] });
});
