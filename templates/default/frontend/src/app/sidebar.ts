import type { NavSidebarGroup, NavSidebarLink } from "pui/nav-sidebar";
import type { Tab } from "./NavTabs";

/** The group whose tabs sit above the footer, apart from the main list. */
const PINNED = "Settings";

/** The nav's tabs as NavSidebar data: a titled group per `group`, in order, and the Settings
 *  group's tabs pinned above the footer. */
export function sidebarNav(tabs: Tab[]): { groups: NavSidebarGroup[]; secondary: NavSidebarLink[] } {
  const groups: NavSidebarGroup[] = [];
  const secondary: NavSidebarLink[] = [];
  for (const tab of tabs) {
    const link = { label: tab.label, href: tab.to, icon: tab.icon };
    if (tab.group === PINNED) {
      secondary.push(link);
      continue;
    }
    const last = groups.at(-1);
    if (last && last.title === tab.group) last.items.push(link);
    else groups.push({ title: tab.group, items: [link] });
  }
  return { groups, secondary };
}

/** The tab a path belongs to: an `end` tab matches its path alone, any other its path and
 *  what lies under it (`/agents/42` → `/agents`); the longest match wins. */
export function currentTab(tabs: Tab[], pathname: string): string | undefined {
  const matches = tabs.filter(({ to, end }) => pathname === to || (!end && pathname.startsWith(to.endsWith("/") ? to : `${to}/`)));
  return matches.sort((a, b) => b.to.length - a.to.length)[0]?.to;
}
