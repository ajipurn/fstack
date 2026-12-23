// @vitest-environment happy-dom
import { matchRoutes } from "react-router";
import { expect, it } from "vitest";
import { canOpen } from "../../app/access";
import { router } from "../../app/router";
import { EVERY_PERMISSION } from "../../test/session";

it("opens Evals, an eval and one of its runs", () => {
  const match = (url: string) => matchRoutes(router.routes, url)?.at(-1);
  expect(match("/evals")?.route.path).toBe("evals");
  expect(match("/evals/e1")).toMatchObject({ route: { path: "evals/:evalId" }, params: { evalId: "e1" } });
  expect(match("/evals/e1/runs/r1")).toMatchObject({ route: { path: "evals/:evalId/runs/:runId" }, params: { evalId: "e1", runId: "r1" } });
});

it("opens Evals, and every page under it, for a role that may view evals, and for no other", () => {
  expect(canOpen("/evals", ["evals.view"])).toBe(true);
  expect(canOpen("/evals/e1/runs/r1", ["evals.view"])).toBe(true);
  expect(canOpen("/evals", EVERY_PERMISSION.filter((permission) => permission !== "evals.view"))).toBe(false);
});
