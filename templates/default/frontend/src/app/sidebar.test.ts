import { expect, it } from "vitest";
import type { Tab } from "./NavTabs";
import { currentTab, sidebarNav } from "./sidebar";

const TABS: Tab[] = [
  { to: "/", label: "Overview", end: true, group: "Workspace" },
  { to: "/agents", label: "Agents", group: "Workspace" },
  { to: "/crm", label: "CRM", group: "Sales" },
  { to: "/configure", label: "Configure", group: "Settings" },
];

it("groups the tabs by their group, in order, and pins Settings above the footer", () => {
  const { groups, secondary } = sidebarNav(TABS);
  expect(groups.map((g) => [g.title, g.items.map((i) => i.label)])).toEqual([
    ["Workspace", ["Overview", "Agents"]],
    ["Sales", ["CRM"]],
  ]);
  expect(secondary.map((link) => link.href)).toEqual(["/configure"]);
});

it("marks the tab a page lives under, and Overview on the home page only", () => {
  expect(currentTab(TABS, "/")).toBe("/");
  expect(currentTab(TABS, "/agents/42/runs/7")).toBe("/agents");
  expect(currentTab(TABS, "/configure/providers")).toBe("/configure");
  expect(currentTab(TABS, "/agentsx")).toBeUndefined();
  expect(currentTab(TABS, "/missing")).toBeUndefined();
});
