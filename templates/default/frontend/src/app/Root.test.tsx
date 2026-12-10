// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root as ReactRoot } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Root } from "./Root";

vi.mock("./session", () => ({ useSession: () => ({ isPending: false, data: { csrf_token: "" } }) }));
vi.mock("./AppShell", async () => {
  const { Breadcrumb } = await import("pui/breadcrumb");
  const { Outlet } = await import("react-router");
  return {
    AppShell: () => (
      <>
        <Breadcrumb items={[{ label: "Agents", href: "/agents" }, { label: "Run" }]} />
        <Outlet />
      </>
    ),
  };
});

let host: HTMLDivElement;
let root: ReactRoot;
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

it("sends pui's links through the router, not a page load", async () => {
  const router = createMemoryRouter(
    [{ element: <Root />, children: [{ path: "/agents/:id/runs/:run" }, { path: "/agents", element: <p>Agent list</p> }] }],
    { initialEntries: ["/agents/a1/runs/r1"] },
  );
  await act(() => root.render(<RouterProvider router={router} />));

  const crumb = [...host.querySelectorAll("a")].find((a) => a.textContent === "Agents")!;
  expect(crumb.getAttribute("href")).toBe("/agents");
  const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  await act(async () => void crumb.dispatchEvent(click));

  expect(click.defaultPrevented).toBe(true);
  expect(router.state.location.pathname).toBe("/agents");
  expect(host.textContent).toContain("Agent list");
});
