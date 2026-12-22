import type { ReactNode } from "react";
import type { NavSidebarItem, NavSidebarLink } from "@/components/pui/nav-sidebar/nav-sidebar";
import type { Tab } from "./NavTabs";

/** A page in the sidebar's panel. */
export type Page = { to: string; label: string; icon?: ReactNode; end?: boolean };

/** A rail icon and the pages its panel lists. */
export type Space = { id: "workspace" | "configure"; label: string; icon: ReactNode; pages: Page[] };

/** What a tab's `useBranch` adds to its row. `count` is the row's badge. With `items` (even
 *  none yet) the row folds open, like the CRM's Companies: "All …" (the page, with the count)
 *  first, then `items` (each one's own page), then `add` (none for a role that can't).
 *  Without `items` it stays a link. */
export type Branch = { count?: number; items?: NavSidebarLink[]; add?: NavSidebarLink };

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

/** A space's pages as NavSidebar rows, each with its branch (by its path): a link with the
 *  branch's count, or a folder for a branch with items. */
export function sidebarItems(pages: Page[], branches: Record<string, Branch> = {}): NavSidebarItem[] {
  return pages.map(({ to, label, icon }) => {
    const { count, items, add } = branches[to] ?? {};
    if (!items) return { href: to, label, icon, badge: count };
    const all = { href: to, label: `All ${label.toLowerCase()}`, badge: count };
    return { label, icon, children: [all, ...items, ...(add ? [add] : [])] };
  });
}

/** Every page a row opens: the space's own and their branches' items (not their `add`). */
export function sidebarPages(pages: Page[], branches: Record<string, Branch> = {}): { to: string; end?: boolean }[] {
  return [...pages, ...pages.flatMap((page) => (branches[page.to]?.items ?? []).map((item) => ({ to: item.href })))];
}

/** The row a path belongs to: an `end` row matches its path alone, any other its path and
 *  what lies under it (`/companies/42/deals/7` → `/companies/42`); the longest match wins. */
export function currentTab(tabs: { to: string; end?: boolean }[], pathname: string): string | undefined {
  const matches = tabs.filter(({ to, end }) => pathname === to || (!end && pathname.startsWith(to.endsWith("/") ? to : `${to}/`)));
  return matches.sort((a, b) => b.to.length - a.to.length)[0]?.to;
}
