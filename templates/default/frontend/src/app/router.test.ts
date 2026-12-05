// @vitest-environment happy-dom
import type { RouteObject } from "react-router";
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
