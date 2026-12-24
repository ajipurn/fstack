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

it("opens Agents, an agent, one of its sessions and one of its runs", () => {
  const match = (url: string) => matchRoutes(router.routes, url)?.at(-1);
  expect(match("/agents")?.route.path).toBe("agents");
  expect(match("/agents/a1")).toMatchObject({ route: { path: "agents/:agentId" }, params: { agentId: "a1" } });
  expect(match("/agents/a1/sessions/s1")).toMatchObject({
    route: { path: "agents/:agentId/sessions/:sessionId" },
    params: { agentId: "a1", sessionId: "s1" },
  });
  expect(match("/agents/a1/runs/r1")).toMatchObject({
    route: { path: "agents/:agentId/runs/:runId" },
    params: { agentId: "a1", runId: "r1" },
  });
});

it("opens Agents, and every page under it, for a role that may view agents, and for no other", () => {
  expect(canOpen("/agents", ["agents.view"])).toBe(true);
  expect(canOpen("/agents/a1/runs/r1", ["agents.view"])).toBe(true);
  expect(canOpen("/agents", EVERY_PERMISSION.filter((permission) => permission !== "agents.view"))).toBe(false);
});

/** Renders the shell in the sidebar layout, the API listing `agents`. */
async function openSidebar(agents: unknown[]) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const api: Record<string, unknown> = { "/api/settings": { nav_position: "side" }, "/api/health": { status: "ok" }, "/api/agents": agents };
  vi.stubGlobal("fetch", async (url: string) => Response.json(api[url] ?? []));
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
}

it("folds the Agents row open to each agent, with its runs, and New agent, in the sidebar", async () => {
  signIn();
  await openSidebar([
    { id: "a1", name: "Ops Helper", runs: 4 },
    { id: "a2", name: "Triage", runs: 0 },
  ]);
  const row = [...document.querySelectorAll<HTMLButtonElement>('nav[aria-label="Workspace"] button[aria-expanded]')].find((b) => b.textContent === "Agents")!;
  await act(async () => row.click());
  // Each link as a person reads it: where it goes, its label and any count.
  const links = [...row.parentElement!.querySelectorAll("a")].map((a) => [a.getAttribute("href"), ...[...a.children].map((part) => part.textContent).filter(Boolean)]);
  expect(links).toEqual([
    ["/agents", "All agents", "2"],
    ["/agents/a1", "Ops Helper", "4"],
    ["/agents/a2", "Triage"],
    ["/agents?new", "New agent"],
  ]);
});
