// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ModelSettings } from "./ModelSettings";
import type { ChatSettings } from "./settings";

let root: Root;
const update = vi.fn();
const offer = vi.fn();
const saved: ChatSettings = {
  system: "",
  version: null,
  examples: [],
  tools: ["current_time"],
  variables: {},
  declared: [],
  temperature: "0.5",
  maxTokens: "500",
  retries: "0",
};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      <ModelSettings
        saved={saved}
        update={update}
        tools={[{ name: "current_time", read_only: true, description: "Time" }]}
        offer={offer}
        model={<span>picker</span>}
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

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === name || b.textContent?.trim() === name)!;

it("resets only the parameters, and sends a tool's change by its id", async () => {
  await act(async () => button("Reset").click());
  expect(update).toHaveBeenCalledWith({ temperature: "", maxTokens: "", retries: "" });
  expect(document.body.textContent).toContain("1 enabled");
  await act(async () => button("Current time").click());
  expect(offer).toHaveBeenCalledWith("current_time", false);
});
