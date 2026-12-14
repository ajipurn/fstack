import { createElement } from "react";
import { expect, it } from "vitest";
import type { Tab } from "./NavTabs";
import { currentTab, sidebarItems, sidebarPages, sidebarSpaces, spaceOf, type Branch } from "./sidebar";

const TABS: Tab[] = [
  { to: "/", label: "Overview", end: true, group: "Workspace" },
  { to: "/companies", label: "Companies", group: "Workspace" },
  { to: "/crm", label: "CRM", group: "Sales" },
  { to: "/configure", label: "Configure", group: "Settings" },
];
const CONFIGURE = [
  { to: "providers", label: "Providers", icon: createElement("svg") },
  { to: "widgets", label: "Widgets", icon: createElement("svg") },
];
const [workspace, configure] = sidebarSpaces(TABS, CONFIGURE, { workspace: null, configure: null });
const BRANCHES: Record<string, Branch> = {
  "/": { count: 2 },
  "/companies": {
    count: 1,
    items: [{ href: "/companies/42", label: "Acme", badge: 4 }],
    add: { href: "/companies?new", label: "New company" },
  },
};

it("puts every tab but Settings' in Workspace, and Configure's pages in Configure", () => {
  expect(workspace.pages.map((page) => page.to)).toEqual(["/", "/companies", "/crm"]);
  expect(configure.pages.map((page) => page.to)).toEqual(["/configure/providers", "/configure/widgets"]);
});

it("shows the space a path belongs to", () => {
  expect(spaceOf("/companies/42")).toBe("workspace");
  expect(spaceOf("/configure")).toBe("configure");
  expect(spaceOf("/configure/appearance")).toBe("configure");
  expect(spaceOf("/configurex")).toBe("workspace");
});

it("makes a page whose branch has items a folder: All first with the count, its items, then add", () => {
  const items = sidebarItems(workspace.pages, BRANCHES);
  expect(items[0]).toMatchObject({ href: "/", label: "Overview", badge: 2 });
  expect(items[1]).toMatchObject({ label: "Companies" });
  expect("children" in items[1] && items[1].children.map(({ href, label, badge }) => [href, label, badge])).toEqual([
    ["/companies", "All companies", 1],
    ["/companies/42", "Acme", 4],
    ["/companies?new", "New company", undefined],
  ]);
  expect(items[2]).toMatchObject({ href: "/crm", badge: undefined });
});

it("folds a page open while its items load, with All alone", () => {
  const [, companies] = sidebarItems(workspace.pages, { "/companies": { items: [] } });
  expect("children" in companies && companies.children.map(({ label }) => label)).toEqual(["All companies"]);
});

it("marks the longest row a path lives under, never an action, and Overview on the home page only", () => {
  const pages = sidebarPages(workspace.pages, BRANCHES);
  expect(pages.map((page) => page.to)).toEqual(["/", "/companies", "/crm", "/companies/42"]);
  expect(currentTab(pages, "/")).toBe("/");
  expect(currentTab(pages, "/companies/42/deals/7")).toBe("/companies/42");
  expect(currentTab(pages, "/companies/7")).toBe("/companies");
  expect(currentTab(pages, "/companiesx")).toBeUndefined();
  expect(currentTab(TABS, "/configure/providers")).toBe("/configure");
  // Another space's branches add none of their pages.
  expect(sidebarPages(configure.pages, BRANCHES).map((page) => page.to)).toEqual(["/configure/providers", "/configure/widgets"]);
});
