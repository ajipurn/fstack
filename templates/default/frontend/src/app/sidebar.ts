import type { ReactNode } from "react";
import type { NavSidebarItem, NavSidebarLink } from "pui/nav-sidebar";
import type { Tab } from "./NavTabs";

/** A page in the sidebar's panel. */
export type Page = { to: string; label: string; icon?: ReactNode; end?: boolean };

/** A rail icon and the pages its panel lists. */
export type Space = { id: "workspace" | "configure"; label: string; icon: ReactNode; pages: Page[] };

/** A page whose row folds open, like the CRM's Companies: "All …" (the page, with its count)
 *  first, then `items` (each one's own page), then `add` (none for a role that can't). */
export type Branch = { items: NavSidebarLink[]; add?: NavSidebarLink };

/** Workspace lists every tab but Settings' (modules' too, in order); Configure lists its own
 *  pages (`configure` paths are relative to /configure). */
export function sidebarSpaces(
  tabs: Tab[],
  configure: { to: string; label: string; icon: ReactNode }[],
  icons: { workspace: ReactNode; configure: ReactNode },
): Space[] {
  return [
    {
      id: "workspace",
      label: "Workspace",
      icon: icons.workspace,
      pages: tabs.filter((tab) => tab.group !== "Settings").map(({ to, label, icon, end }) => ({ to, label, icon, end })),
    },
    {
      id: "configure",
      label: "Configure",
      icon: icons.configure,
      pages: configure.map((page) => ({ to: `/configure/${page.to}`, label: page.label, icon: page.icon })),
    },
  ];
}

/** The space a path belongs to. */
export function spaceOf(pathname: string): Space["id"] {
  return pathname === "/configure" || pathname.startsWith("/configure/") ? "configure" : "workspace";
}

/** A space's pages as NavSidebar rows: a link each with the count `counts` has for its path,
 *  or a folder for a page with a branch. */
export function sidebarItems(
  pages: Page[],
  counts: Record<string, number | undefined>,
  branches: Record<string, Branch> = {},
): NavSidebarItem[] {
  return pages.map(({ to, label, icon }) => {
    const branch = branches[to];
    if (!branch) return { href: to, label, icon, badge: counts[to] };
    const all = { href: to, label: `All ${label.toLowerCase()}`, badge: counts[to] };
    return { label, icon, children: [all, ...branch.items, ...(branch.add ? [branch.add] : [])] };
  });
}

/** Every page a row opens: the space's own and its branches' items (not their `add`). */
export function sidebarPages(pages: Page[], branches: Record<string, Branch> = {}): { to: string; end?: boolean }[] {
  return [...pages, ...Object.values(branches).flatMap((branch) => branch.items.map((item) => ({ to: item.href })))];
}

/** The row a path belongs to: an `end` row matches its path alone, any other its path and
 *  what lies under it (`/agents/42/runs/7` → `/agents/42`); the longest match wins. */
export function currentTab(tabs: { to: string; end?: boolean }[], pathname: string): string | undefined {
  const matches = tabs.filter(({ to, end }) => pathname === to || (!end && pathname.startsWith(to.endsWith("/") ? to : `${to}/`)));
  return matches.sort((a, b) => b.to.length - a.to.length)[0]?.to;
}
