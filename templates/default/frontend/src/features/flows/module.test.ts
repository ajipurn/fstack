// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryRouter, matchRoutes, RouterProvider } from "react-router";
import { expect, it, onTestFinished, vi } from "vitest";
import { canOpen } from "../../app/access";
import { AppShell } from "../../app/AppShell";
import { router } from "../../app/router";
import { queryClient } from "../../lib/query";
import { EVERY_PERMISSION, signIn } from "../../test/session";

it("opens Flows, a flow and one of its runs", () => {
  const match = (url: string) => matchRoutes(router.routes, url)?.at(-1);
  expect(match("/flows")?.route.path).toBe("flows");
  expect(match("/flows/digest")).toMatchObject({ route: { path: "flows/:name" }, params: { name: "digest" } });
  expect(match("/flows/digest/runs/r1")).toMatchObject({ route: { path: "flows/:name/runs/:runId" }, params: { name: "digest", runId: "r1" } });
});

it("opens Flows, and every page under it, for a role that may view flows, and for no other", () => {
  expect(canOpen("/flows", ["flows.view"])).toBe(true);
  expect(canOpen("/flows/digest/runs/r1", ["flows.view"])).toBe(true);
  expect(canOpen("/flows", EVERY_PERMISSION.filter((permission) => permission !== "flows.view"))).toBe(false);
});

/** Renders the shell in the sidebar layout, the API listing `flows`; answers what it asked the API. */
async function openSidebar(flows: unknown[]) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const api: Record<string, unknown> = { "/api/settings": { nav_position: "side" }, "/api/health": { status: "ok" }, "/api/flows": flows };
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    return Response.json(api[url] ?? []);
  });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  onTestFinished(async () => {
    await act(() => root.unmount());
    queryClient.clear();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });
  // At a page of the core's: "/" goes on to the project's `home`, if it has one.
  const shell = createMemoryRouter([{ element: createElement(AppShell), children: [{ path: "*", element: null }] }], { initialEntries: ["/usage"] });
  await act(async () => root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(RouterProvider, { router: shell }))));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
  return asked;
}

it("folds the Flows row open to each flow, with its runs, in the sidebar", async () => {
  signIn();
  await openSidebar([
    { name: "digest", title: "Digest", runs: 3 },
    { name: "triage", title: "Triage", runs: 0 },
  ]);
  const row = [...document.querySelectorAll<HTMLButtonElement>('nav[aria-label="Workspace"] button[aria-expanded]')].find((b) => b.textContent === "Flows")!;
  await act(async () => row.click());
  // Each link as a person reads it: where it goes, its label and any count. Flows are code: no add.
  const links = [...row.parentElement!.querySelectorAll("a")].map((a) => [a.getAttribute("href"), ...[...a.children].map((part) => part.textContent).filter(Boolean)]);
  expect(links).toEqual([
    ["/flows", "All flows", "2"],
    ["/flows/digest", "Digest", "3"],
    ["/flows/triage", "Triage"],
  ]);
});

it("fetches no flows for a role that can't view them", async () => {
  signIn(EVERY_PERMISSION.filter((permission) => !permission.startsWith("flows.")));
  const asked = await openSidebar([{ name: "digest", title: "Digest", runs: 3 }]);
  expect(asked).toContain("/api/settings");
  expect(asked).not.toContain("/api/flows");
});
