// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { SelectionBar } from "./SelectionBar";

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("floats centred over the content area, not the whole window", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // A sidebar 316px wide leaves the content area 900px from there.
  const content = document.body.appendChild(document.createElement("div"));
  content.className = "app-content";
  content.getBoundingClientRect = () => ({ left: 316, width: 900, top: 0, right: 1216, bottom: 800, height: 800, x: 316, y: 0, toJSON: () => ({}) });
  const root = createRoot(content.appendChild(document.createElement("div")));
  await act(async () => root.render(<SelectionBar count={2} noun="model" onClear={() => {}} actions={[{ label: "Delete", onClick: () => {} }]} />));
  const dock = document.querySelector<HTMLElement>(".selection-dock")!;
  expect(dock.parentElement).toBe(document.body);
  expect([dock.style.left, dock.style.width]).toEqual(["316px", "900px"]);
  expect(dock.textContent).toContain("Delete");
  await act(async () => root.unmount());
});
