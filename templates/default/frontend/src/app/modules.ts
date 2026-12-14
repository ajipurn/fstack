import type { ReactNode } from "react";
import type { RouteObject } from "react-router";
import type { Permission } from "../lib/types";
import type { Tab } from "./NavTabs";

/** A page under Configure: its item in Configure's list and its route, from one entry. */
export type ConfigurePage = { to: string; label: string; icon: ReactNode; lazy: RouteObject["lazy"] };

/**
 * A feature that plugs into the dashboard without editing it: `src/features/<name>/module.ts`
 * default-exports one (`export default { … } satisfies Module`). Keep it tiny, it loads with
 * the shell: pages behind `lazy` imports, icons with `createElement`, types imported as types.
 */
export type Module = {
  /** Routes beside the core pages (`{ path: "widgets", lazy: … }`), on paths of their own. */
  routes?: RouteObject[];
  /** Main navigation tabs, right after the Playground, beside the other tools. A tab's
   *  `useBranch`, a React hook, gives its sidebar row a count, or the pages it folds open to
   *  (`Branch` in app/sidebar.ts). The shell calls it whatever the role can open: gate what it
   *  fetches with `useCan`. */
  tabs?: Tab[];
  /** Pages under Configure (`to` is relative: "widgets" is /configure/widgets), on paths of their own. */
  configure?: ConfigurePage[];
  /** What its pages need, by path (`{ "/widgets": ["widgets.view"] }`, see app/access.ts): a
   *  role without one of them doesn't see the page. The API's own routes decide regardless. */
  access?: Record<string, Permission[]>;
};

const found = import.meta.glob<Module>("../features/*/module.ts", { eager: true, import: "default" });

/** Every feature's module, in folder order. A default project has none. */
export const MODULES: Module[] = Object.keys(found)
  .sort()
  .map((path) => found[path]);

export const MODULE_ROUTES = MODULES.flatMap((module) => module.routes ?? []);
export const MODULE_TABS = MODULES.flatMap((module) => module.tabs ?? []);
export const MODULE_CONFIGURE = MODULES.flatMap((module) => module.configure ?? []);
export const MODULE_ACCESS: Record<string, Permission[]> = Object.assign({}, ...MODULES.map((module) => module.access ?? {}));

/** `tabs` with `extra` (the modules' tabs) right after the tab to `after`; without one, just
 *  before the first Settings tab, or at the end without that. The rest keep their order, and
 *  so their sidebar groups. */
export function withModuleTabs(tabs: Tab[], extra: Tab[] = MODULE_TABS, after?: string): Tab[] {
  const anchor = after === undefined ? -1 : tabs.findIndex((tab) => tab.to === after);
  const at = anchor >= 0 ? anchor + 1 : tabs.findIndex((tab) => tab.group === "Settings");
  return at < 0 ? [...tabs, ...extra] : [...tabs.slice(0, at), ...extra, ...tabs.slice(at)];
}
