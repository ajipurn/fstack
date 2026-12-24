import {
  ArrowUpRightFromSquare,
  ChartColumn,
  Comments,
  FileText,
  Gear,
  House,
  Plus,
  Pulse,
  Volume,
  VolumeXmark,
} from "../ui/icons";
import { IconLock } from "@tabler/icons-react";
import { ButtonLink } from "@/components/pui/button/button";
import { UserMenu } from "@/components/pui/user-menu/user-menu";
import { Tooltip } from "@/components/pui/tooltip/tooltip";
import { useState } from "react";
import { Navigate, Outlet, useLocation, type Location } from "react-router";
import { CONFIGURE_PAGES } from "../features/configure/pages";
import { useHealth, usePrompts } from "../lib/hooks";
import { useSoundEnabled } from "../lib/sound";
import { useTheme } from "../lib/theme";
import { Empty, useScrollbars } from "../ui";
import { glyph } from "../ui/icons";
import { canOpen } from "./access";
import { APP_NAME } from "./brand";
import { BrandMark } from "./BrandMark";
import { OVERVIEW, projectTabs } from "./home";
import { MODULE_HOME, MODULE_TABS, withModuleTabs } from "./modules";
import { NavTabs, type Tab } from "./NavTabs";
import { useLook } from "./look";
import { useNavLayout } from "./navLayout";
import { RailSidebar } from "./RailSidebar";
import { currentTab, sidebarItems, sidebarPages, sidebarSpaces, spaceOf, type Branch } from "./sidebar";
import { appStatus, type AppStatus } from "./status";
import { useCan, usePermissions, useSignedInAs, useSignOut } from "./session";

/** Overview's row counts the jobs running now. */
function useOverviewBranch(): Branch {
  return { count: useHealth().data?.worker?.running || undefined };
}

/** The Prompts row folds open to each prompt, with its published versions as badge, and New
 *  prompt for a role that may make one. */
function usePromptsBranch(): Branch {
  const prompts = usePrompts(useCan("prompts.view")).data;
  const canAdd = useCan("prompts.edit");
  return {
    count: prompts?.length,
    items: (prompts ?? []).map((p) => ({ href: `/prompts/${p.key}`, label: p.name, badge: p.published_count || undefined })),
    add: canAdd ? { href: "/prompts?new", label: "New prompt", icon: <Plus /> } : undefined,
  };
}

const TABS: Tab[] = [
  { to: "/", label: "Overview", icon: <House />, end: true, group: "Workspace", useBranch: useOverviewBranch },
  { to: "/playground", label: "Playground", icon: <Comments />, group: "Workspace" },
  { to: "/prompts", label: "Prompts", icon: <FileText />, group: "Workspace", useBranch: usePromptsBranch },
  { to: "/usage", label: "Usage", icon: <ChartColumn />, group: "Workspace" },
  { to: "/configure", label: "Configure", icon: <Gear />, group: "Settings" },
];

// Modules' tabs (./modules.ts) go right after the Playground, beside the other tools; TABS
// keep their order. The core pages that modules hide go, and their `home` comes first
// (./home.ts).
const NAV = projectTabs(withModuleTabs(TABS, MODULE_TABS, "/playground"));
const Lock = glyph(IconLock);

/** Every tab's branch (`useBranch`), by its path. It calls the hook of every tab in NAV, in
 *  NAV's order, whatever the role can open: NAV never changes, so the hooks run in the same
 *  order on every render. */
function useBranches(): Record<string, Branch> {
  const branches: Record<string, Branch> = {};
  for (const tab of NAV) if (tab.useBranch) branches[tab.to] = tab.useBranch();
  return branches;
}

/** The tabs and Configure pages the signed-in role can open (app/access.ts). */
function useOpenPages() {
  const held = usePermissions();
  return {
    tabs: NAV.filter((tab) => canOpen(tab.to, held)),
    configure: CONFIGURE_PAGES.filter((page) => canOpen(`/configure/${page.to}`, held)),
  };
}

/**
 * The account's menu (pui's UserMenu) behind its avatar: in the header, or at the foot of the
 * sidebar's rail, opening toward the page. The identity is the member whose key signed in,
 * with their role under their name ("Owner" for APP_ACCESS_KEY); then sounds, the API
 * reference outside production, the light/dark/system switch, and sign out.
 */
function AccountMenu({ placement }: { placement: "header" | "rail" }) {
  const signOut = useSignOut();
  const who = useSignedInAs();
  const [theme, setTheme] = useTheme();
  const [sound, toggleSound] = useSoundEnabled();
  // The API only serves /api/docs outside production.
  const docs = useHealth().data?.environment !== "production";
  return (
    <UserMenu
      user={who.member ? { name: who.member.name, email: who.role?.name ?? "" } : { name: "Owner", email: "The owner’s key: every permission" }}
      align={placement === "rail" ? "start" : "end"}
      showTheme
      theme={theme}
      onThemeChange={setTheme}
      items={[
        { label: sound ? "Mute sounds" : "Enable sounds", icon: sound ? <VolumeXmark /> : <Volume />, onSelect: toggleSound },
        ...(docs
          ? [{ label: "API reference", icon: <ArrowUpRightFromSquare />, onSelect: () => window.open("/api/docs", "_blank", "noopener") }]
          : []),
      ]}
      // The menu shows the sign-out's progress until it settles; the session ends either way.
      onSignOut={() => signOut.mutateAsync().catch(() => undefined)}
    />
  );
}

const TONE: Record<AppStatus["tone"], string> = { ok: "text-ok", warn: "text-warn", danger: "text-danger", neutral: "text-faint" };

/** The API and the background worker as one connection icon in the status's colour
 *  (`/api/health`, `appStatus`), a line each in its tooltip: in the header, or at the foot
 *  of the sidebar's rail. */
function StatusIndicator({ placement }: { placement: "header" | "rail" }) {
  const status = appStatus(useHealth());
  return (
    <Tooltip content={status.lines.map((line) => <div key={line}>{line}</div>)} side={placement === "rail" ? "right" : "bottom"}>
      <span
        className={`app-status ${TONE[status.tone]}`}
        data-placement={placement}
        tabIndex={0}
        role="img"
        aria-label={`Status. ${status.lines.join(". ")}.`}
      >
        <Pulse width={16} height={16} aria-hidden="true" />
      </span>
    </Tooltip>
  );
}

/** Brand, actions and a row of tabs, stuck to the top. */
function Header() {
  const { tabs } = useOpenPages();
  return (
    <header className="app-header">
      <div className="app-header-inner">
        <div className="app-topbar">
          <a href="/" className="crumb brand-link -ml-2 gap-2.5">
            <BrandMark />
            <span className="truncate font-semibold tracking-[-0.01em]">{APP_NAME}</span>
          </a>
          <div className="flex-1" />
          <StatusIndicator placement="header" />
          <AccountMenu placement="header" />
        </div>
        <NavTabs tabs={tabs} />
      </div>
    </header>
  );
}

/**
 * The sidebar layout's column (`RailSidebar`): a rail with the brand, the Workspace and
 * Configure spaces, and the status and the account at its foot; beside it the space's pages
 * in pui's NavSidebar, each row with what its tab's `useBranch` gives: a count, or the pages
 * it folds open to (Prompts to each prompt). Its rows are links, and the URL picks the
 * current one.
 */
function Sidebar() {
  const location = useLocation();
  const { pathname } = location;
  const branches = useBranches();
  const open = useOpenPages();
  const spaces = sidebarSpaces(open.tabs, open.configure, { workspace: <House />, configure: <Gear /> });
  // The rail shows a space without leaving the page; any navigation (Back too: each one is a
  // new location) shows the page's own space again.
  const [picked, setPicked] = useState<{ id: string; at: Location }>();
  const id = picked?.at === location ? picked.id : spaceOf(pathname);
  const space = spaces.find((s) => s.id === id) ?? spaces[0];

  return (
    <div className="app-sidebar">
      <RailSidebar
        spaces={spaces}
        space={space.id}
        onSpaceChange={(next) => setPicked({ id: next, at: location })}
        brand={
          <a href="/" className="rail-brand" aria-label={APP_NAME}>
            <BrandMark />
          </a>
        }
        foot={
          <>
            <StatusIndicator placement="rail" />
            <AccountMenu placement="rail" />
          </>
        }
        groups={[{ items: sidebarItems(space.pages, branches) }]}
        current={currentTab(sidebarPages(space.pages, branches), pathname)}
      />
    </div>
  );
}

/** In a page's place when the signed-in role can't open it. */
function NoAccess() {
  return (
    <Empty
      icon={<Lock />}
      title="Your role can’t open this page"
      action={
        <ButtonLink size="sm" variant="secondary" href="/">
          Go to the start
        </ButtonLink>
      }
    >
      Ask whoever holds the owner’s key for a role that can.
    </Empty>
  );
}

/** The page, if the signed-in role can open it, else NoAccess. The start ("/") is Overview;
 *  where a module says otherwise, or for a role that can't open Overview, it goes on to the
 *  module's `home`, or to the first page that the role can open. */
function Page({ pathname }: { pathname: string }) {
  const held = usePermissions();
  const { tabs } = useOpenPages();
  const opens = canOpen(pathname, held);
  if (pathname === "/" && !(OVERVIEW === "/" && opens)) {
    const home = MODULE_HOME && canOpen(MODULE_HOME, held) ? MODULE_HOME : tabs[0]?.to;
    return <Navigate to={home ?? "/configure"} replace />;
  }
  return opens ? <Outlet /> : <NoAccess />;
}

export function AppShell() {
  const { pathname } = useLocation();
  // Configure → Layout picks it for the workspace; below `md` a sidebar folds into the header.
  const nav = useNavLayout();
  // The workspace's accent, density, corners and scale (Configure → Appearance).
  useLook();
  const section = pathname.split("/")[1] ?? "";
  // Beside the sidebar the page scrolls inside its sheet, with the same overlay scrollbars
  // as the body's; with the header the body scrolls, so sticky bits stick to the window.
  const { host, viewport } = useScrollbars(nav === "side");
  // Only the bar swaps when the layout changes: the page in .app-content stays mounted.
  return (
    <div className="app-shell" data-nav={nav}>
      {nav === "side" ? <Sidebar /> : <Header />}
      <div ref={host} className="app-content">
        <div ref={viewport} className="app-viewport">
          <main key={section} className="page route-enter">
            <Page pathname={pathname} />
          </main>
        </div>
      </div>
    </div>
  );
}
