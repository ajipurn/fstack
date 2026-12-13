// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageSkeleton, Skeleton } from "./Skeleton";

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

it("holds a busy skeleton until it loads, then shows what it was waiting for", async () => {
  const draw = (loading: boolean) =>
    act(async () =>
      root.render(
        <Skeleton loading={loading} width="6rem" height={24}>
          <span className="value">$1.20</span>
        </Skeleton>,
      ),
    );
  await draw(true);
  expect(host.querySelector("[aria-busy]")).not.toBeNull();
  expect(host.querySelector(".value")).toBeNull();
  await draw(false);
  expect(host.querySelector("[aria-busy]")).toBeNull();
  expect(host.querySelector(".value")?.textContent).toBe("$1.20");
});

it("draws a page's shape while it loads: a header and a panel, not one block", async () => {
  await act(async () => root.render(<PageSkeleton />));
  expect(host.querySelector("[aria-busy]")).not.toBeNull();
  expect(host.querySelector(".page-head")).not.toBeNull();
  expect(host.querySelector(".panel .panel-head")).not.toBeNull();
});
