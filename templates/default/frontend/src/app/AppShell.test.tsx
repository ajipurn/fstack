// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../lib/query";
import { signIn } from "../test/session";
import { AppShell } from "./AppShell";

// The core's shell alone: what a project's modules add to it, open on or hide is home.test.tsx's.
vi.mock("./modules", async (load) => ({ ...(await load<typeof import("./modules")>()), MODULE_TABS: [], MODULE_HOME: undefined, MODULE_HIDDEN: [] }));

let root: Root;
// What the API answers, by URL; anything else is an empty list.
let api: Record<string, unknown>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // The header layout: its tabs are plain links.
  api = { "/api/settings": { nav_position: "top" }, "/api/health": { status: "ok" } };
  vi.stubGlobal("fetch", async (url: string) => Response.json(api[url] ?? []));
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
// The sidebar's links in `scope` as a person reads them: where each goes, its label and any count.
const links = (scope: Element) => [...scope.querySelectorAll("a")].map((a) => [a.getAttribute("href"), ...[...a.children].map((part) => part.textContent).filter(Boolean)]);
const sidebar = () => document.querySelector('nav[aria-label="Workspace"]')!;
const folder = (label: string) => [...sidebar().querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].find((button) => button.textContent === label)!;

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
  expect(tabs()).toEqual(["Overview", "Playground", "Prompts", "Usage", "Configure"]);
  expect(document.querySelector('[aria-label^="Account menu, Owner"]')).toBeTruthy();
  expect(document.body.textContent).toContain("Overview page");
});

it("counts the running jobs on Overview's row, and folds Prompts open to each prompt and New prompt, in the sidebar", async () => {
  signIn();
  api["/api/settings"] = { nav_position: "side" };
  api["/api/health"] = { status: "ok", worker: { online: true, workers: 1, queued: 0, running: 2 } };
  api["/api/prompts"] = [{ key: "summarize", name: "Summarize", published_count: 3, used_by: [] }];
  await open("/");
  expect(links(sidebar())[0]).toEqual(["/", "Overview", "2"]);
  await act(async () => folder("Prompts").click());
  expect(links(folder("Prompts").parentElement!)).toEqual([
    ["/prompts", "All prompts", "1"],
    ["/prompts/summarize", "Summarize", "3"],
    ["/prompts?new", "New prompt"],
  ]);
});
