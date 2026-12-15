// @vitest-environment happy-dom
import { matchRoutes } from "react-router";
import { expect, it } from "vitest";
import { canOpen } from "../../app/access";
import { router } from "../../app/router";
import { EVERY_PERMISSION } from "../../test/session";
import { CONFIGURE_PAGES } from "../configure/pages";

it("opens Members and Roles under Configure", () => {
  const match = (url: string) => matchRoutes(router.routes, url)?.at(-1);
  expect(match("/configure/members")?.route.path).toBe("members");
  expect(match("/configure/roles")?.route.path).toBe("roles");
});

it("lists Members and Roles in Configure, after its own pages", () => {
  const pages = CONFIGURE_PAGES.map((page) => page.label);
  expect(pages.slice(0, 3)).toEqual(["Providers", "Models & pricing", "Appearance"]);
  expect(pages).toContain("Members");
  expect(pages.indexOf("Roles")).toBe(pages.indexOf("Members") + 1);
});

it("opens them for a role that may manage members and roles, and for no other", () => {
  for (const path of ["/configure/members", "/configure/roles"]) {
    expect(canOpen(path, ["roles.manage"])).toBe(true);
    expect(canOpen(path, EVERY_PERMISSION.filter((permission) => permission !== "roles.manage"))).toBe(false);
  }
});
