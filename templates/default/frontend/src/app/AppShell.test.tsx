// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../lib/query";
import { signIn } from "../test/session";
import { AppShell } from "./AppShell";
import { MODULE_TABS } from "./modules";

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // The header layout: its tabs are plain links.
  vi.stubGlobal("fetch", async (url: string) => Response.json(url.endsWith("/settings") ? { nav_position: "top" } : url.endsWith("/health") ? { status: "ok" } : []));
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(() => root.unmount());
  queryClient.clear();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function open(path: string) {
  const router = createMemoryRouter(
    [
      {
        element: <AppShell />,
        children: [
          { index: true, element: <p>Overview page</p> },
          { path: "prompts", element: <p>Prompts page</p> },
          { path: "usage", element: <p>Usage page</p> },
          { path: "configure/*", element: <p>Configure page</p> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
  return router;
}

const tabs = () => [...document.querySelectorAll('nav[aria-label="Main"] a')].map((a) => a.textContent?.trim());

it("shows a member the pages their role can open, and in place of one it can't, says so", async () => {
  signIn(["prompts.view"], { id: "r1", name: "Readers" }, { id: "m1", name: "Jordan Blake" });
  await open("/usage");
  expect(tabs()).toEqual(["Prompts", "Configure"]);
  expect(document.querySelector('[aria-label^="Account menu, Jordan Blake"]')).toBeTruthy();
  expect(document.body.textContent).toContain("Your role can’t open this page");
  expect(document.body.textContent).not.toContain("Usage page");
});

it("starts a role on the first page it can open", async () => {
  signIn(["prompts.view"], { id: "r1", name: "Readers" });
  const router = await open("/");
  expect(router.state.location.pathname).toBe("/prompts");
  expect(document.body.textContent).toContain("Prompts page");
});

it("opens every page for the owner's key", async () => {
  signIn();
  await open("/");
  // Every module's tabs right after the Playground, then the rest of the core's.
  const modules = MODULE_TABS.map((tab) => tab.label);
  expect(tabs()).toEqual(["Overview", "Playground", ...modules, "Agents", "Prompts", "Usage", "Configure"]);
  expect(document.querySelector('[aria-label^="Account menu, Owner"]')).toBeTruthy();
  expect(document.body.textContent).toContain("Overview page");
});
