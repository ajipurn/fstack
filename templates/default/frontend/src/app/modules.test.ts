import { describe, expect, it } from "vitest";
import { MODULE_CONFIGURE, MODULE_ROUTES, MODULE_TABS, MODULES, withModuleTabs } from "./modules";
import type { Tab } from "./NavTabs";

// The files modules.ts loads, listed without importing them.
const FILES = Object.keys(import.meta.glob("../features/*/module.ts"));

it("holds each src/features/<name>/module.ts and only what they list", () => {
  expect(MODULES).toHaveLength(FILES.length);
  expect(MODULE_ROUTES).toEqual(MODULES.flatMap((module) => module.routes ?? []));
  expect(MODULE_TABS).toEqual(MODULES.flatMap((module) => module.tabs ?? []));
  expect(MODULE_CONFIGURE).toEqual(MODULES.flatMap((module) => module.configure ?? []));
});

it("has one module at most that says where the dashboard opens", () => {
  expect(MODULES.filter((module) => module.home).length).toBeLessThanOrEqual(1);
});

describe("withModuleTabs", () => {
  const tab = (to: string, group: string): Tab => ({ to, label: to, group });
  const tabs = [tab("/", "Workspace"), tab("/configure", "Settings"), tab("/help", "Support")];

  it("puts modules' tabs just before Settings and keeps the rest in their order", () => {
    const targets = (list: Tab[]) => list.map((item) => item.to);
    expect(targets(withModuleTabs(tabs, [tab("/widgets", "Workspace")]))).toEqual(["/", "/widgets", "/configure", "/help"]);
    expect(withModuleTabs(tabs, [])).toEqual(tabs);
    expect(targets(withModuleTabs(tabs.slice(0, 1), [tab("/widgets", "Workspace")]))).toEqual(["/", "/widgets"]);
  });

  it("puts them right after the tab they follow, when there is one", () => {
    const targets = (list: Tab[]) => list.map((item) => item.to);
    const core = [tab("/", "Workspace"), tab("/tools", "Workspace"), tab("/usage", "Workspace"), ...tabs.slice(1)];
    const extra = [tab("/a", "Workspace"), tab("/b", "Workspace")];
    expect(targets(withModuleTabs(core, extra, "/tools"))).toEqual(["/", "/tools", "/a", "/b", "/usage", "/configure", "/help"]);
    expect(targets(withModuleTabs(core, extra, "/gone"))).toEqual(["/", "/tools", "/usage", "/a", "/b", "/configure", "/help"]);
  });
});
