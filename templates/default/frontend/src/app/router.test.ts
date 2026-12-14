// @vitest-environment happy-dom
import { matchRoutes, type RouteObject } from "react-router";
import { expect, it } from "vitest";
import { router } from "./router";

/** The paths of `routes`, an index route as "(index)", each of them once or more. */
function paths(routes: RouteObject[] = []): string[] {
  return routes.map((route) => (route.index ? "(index)" : (route.path ?? "(layout)")));
}

function repeated(routes: RouteObject[] = []): string[] {
  const all = paths(routes);
  return all.filter((path, index) => all.indexOf(path) !== index);
}

// A module's page on a path a core page or another module already uses would shadow it (or
// be shadowed): two routes on one path match by position.
it("uses each path once, modules' pages and Configure's included", () => {
  const [root] = router.routes;
  expect(repeated(root.children)).toEqual([]);
  const configure = root.children?.find((route) => route.path === "configure");
  expect(paths(configure?.children)).toContain("providers");
  expect(repeated(configure?.children)).toEqual([]);
});

it("sends the old Run page, and the prompt it was asked for, to the Playground", async () => {
  const [root] = router.routes;
  const run = root.children?.find((route) => route.path === "run");
  const loader = run?.loader as (args: { request: Request }) => Promise<Response> | Response;
  const response = await loader({ request: new Request("http://app.test/run?prompt=summarize") });
  expect(response.status).toBe(302);
  expect(response.headers.get("Location")).toBe("/playground?prompt=summarize");
});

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

it("opens Audio, with its tab and recording in the query", () => {
  const match = matchRoutes(router.routes, "/audio?tab=speech&recording=r1")?.at(-1);
  expect(match?.route.path).toBe("audio");
  expect(match?.pathname).toBe("/audio");
});
