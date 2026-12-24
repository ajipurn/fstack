// @vitest-environment happy-dom
import { matchRoutes, type RouteObject } from "react-router";
import { expect, it } from "vitest";
import { MODULE_HOME } from "./modules";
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

// "/" goes to a module's `home`, and a path that isn't a page goes to "/": it would never end.
// A query or a hash would hide what the page needs from app/access.ts.
it.runIf(MODULE_HOME)("opens on a page that there is", () => {
  const page = matchRoutes(router.routes, MODULE_HOME!)?.at(-1)?.route;
  expect(MODULE_HOME).toMatch(/^\/[^?#]+$/);
  expect(page?.path).not.toBe("*");
});

it("sends the old Run page, and the prompt it was asked for, to the Playground", async () => {
  const [root] = router.routes;
  const run = root.children?.find((route) => route.path === "run");
  const loader = run?.loader as (args: { request: Request }) => Promise<Response> | Response;
  const response = await loader({ request: new Request("http://app.test/run?prompt=summarize") });
  expect(response.status).toBe(302);
  expect(response.headers.get("Location")).toBe("/playground?prompt=summarize");
});
