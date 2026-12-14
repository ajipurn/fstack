// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PlaygroundSettings } from "./PlaygroundSettings";

let root: Root;
const update = vi.fn();
const offer = vi.fn();
const saved = {
  system: "Be concise.",
  version: { id: "v1", key: "summary", version: 1 },
  tools: ["current_time"],
  variables: {},
  temperature: "0.5",
  maxTokens: "500",
  retries: "0",
};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      <PlaygroundSettings
        saved={saved}
        variables={[]}
        tools={[{ name: "current_time", read_only: true, description: "Time" }]}
        update={update}
        offer={offer}
      />,
    ),
  );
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

it("resets only generation parameters and sends tool changes using the original tool id", async () => {
  await click("Reset parameters");
  expect(update).toHaveBeenCalledWith({ temperature: "", maxTokens: "", retries: "" });
  await click("Current time");
  expect(offer).toHaveBeenCalledWith("current_time", false);
});

it("keeps prompt attribution until an edited draft is applied", async () => {
  await click("Expand system message");
  const input = document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!;
  expect(input.value).toBe(saved.system);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "New instructions");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(update).not.toHaveBeenCalled();
  await click("Apply");
  expect(update).toHaveBeenCalledWith({ system: "New instructions", version: null });
});
