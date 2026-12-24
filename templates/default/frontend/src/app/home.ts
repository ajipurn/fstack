import { MODULE_HIDDEN, MODULE_HOME, type CorePage } from "./modules";
import type { Tab } from "./NavTabs";

/** What a project's modules say of the core's pages (`home` and `hide` in ./modules.ts). */
type Choice = { home?: string; hide?: CorePage[] };
const CHOICE: Choice = { home: MODULE_HOME, hide: MODULE_HIDDEN };

/** Overview's path: the start ("/"), or one of its own once the dashboard opens on another
 *  page. Hidden, it has none. */
export function overviewPath({ home, hide = [] }: Choice): "/" | "/overview" | undefined {
  if (hide.includes("overview")) return undefined;
  return home ? "/overview" : "/";
}

export const OVERVIEW = overviewPath(CHOICE);

/** The main navigation as the project wants it: `tabs` without the hidden core pages, and the
 *  tab of the page the dashboard opens on first. */
export function projectTabs(tabs: Tab[], choice = CHOICE): Tab[] {
  const { home, hide = [] } = choice;
  const hidden = hide.map((page) => (page === "overview" ? "/" : `/${page}`));
  const overview = overviewPath(choice);
  const shown = tabs.filter((tab) => !hidden.includes(tab.to)).map((tab) => (tab.to === "/" && overview ? { ...tab, to: overview } : tab));
  return [...shown.filter((tab) => tab.to === home), ...shown.filter((tab) => tab.to !== home)];
}
