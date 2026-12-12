import { createElement } from "react";
import { expect, it } from "vitest";
import type { Tab } from "./NavTabs";
import { currentTab, sidebarItems, sidebarPages, sidebarSpaces, spaceOf, type Branch } from "./sidebar";

const TABS: Tab[] = [
  { to: "/", label: "Overview", end: true, group: "Workspace" },
  { to: "/agents", label: "Agents", group: "Workspace" },
  { to: "/crm", label: "CRM", group: "Sales" },
  { to: "/configure", label: "Configure", group: "Settings" },
];
const CONFIGURE = [
  { to: "providers", label: "Providers", icon: createElement("svg") },
  { to: "widgets", label: "Widgets", icon: createElement("svg") },
];
const [workspace, configure] = sidebarSpaces(TABS, CONFIGURE, { workspace: null, configure: null });
const BRANCHES: Record<string, Branch> = {
  "/agents": {
    items: [{ href: "/agents/42", label: "Ops Helper", badge: 4 }],
    add: { href: "/agents?new", label: "New agent" },
  },
};

it("puts every tab but Settings' in Workspace, and Configure's pages in Configure", () => {
  expect(workspace.pages.map((page) => page.to)).toEqual(["/", "/agents", "/crm"]);
  expect(configure.pages.map((page) => page.to)).toEqual(["/configure/providers", "/configure/widgets"]);
});

it("shows the space a path belongs to", () => {
  expect(spaceOf("/agents/42")).toBe("workspace");
  expect(spaceOf("/configure")).toBe("configure");
  expect(spaceOf("/configure/appearance")).toBe("configure");
  expect(spaceOf("/configurex")).toBe("workspace");
});

it("makes a page with a branch a folder: All first with the page's count, its items, then add", () => {
  const items = sidebarItems(workspace.pages, { "/": 2, "/agents": 1 }, BRANCHES);
  expect(items[0]).toMatchObject({ href: "/", label: "Overview", badge: 2 });
  expect(items[1]).toMatchObject({ label: "Agents" });
  expect("children" in items[1] && items[1].children.map(({ href, label, badge }) => [href, label, badge])).toEqual([
    ["/agents", "All agents", 1],
    ["/agents/42", "Ops Helper", 4],
    ["/agents?new", "New agent", undefined],
  ]);
  expect(items[2]).toMatchObject({ href: "/crm", badge: undefined });
});

it("marks the longest row a path lives under, never an action, and Overview on the home page only", () => {
  const pages = sidebarPages(workspace.pages, BRANCHES);
  expect(pages.map((page) => page.to)).toEqual(["/", "/agents", "/crm", "/agents/42"]);
  expect(currentTab(pages, "/")).toBe("/");
  expect(currentTab(pages, "/agents/42/runs/7")).toBe("/agents/42");
  expect(currentTab(pages, "/agents/7")).toBe("/agents");
  expect(currentTab(pages, "/agentsx")).toBeUndefined();
  expect(currentTab(TABS, "/configure/providers")).toBe("/configure");
});
