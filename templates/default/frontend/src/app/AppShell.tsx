import {
  ArrowUpRightFromSquare,
  ChartColumn,
  Comments,
  FileText,
  Gear,
  House,
  Microphone,
  Persons,
  Plus,
  Pulse,
  Volume,
  VolumeXmark,
} from "@gravity-ui/icons";
import { UserMenu } from "pui/user-menu";
import { Tooltip } from "pui/tooltip";
import { useState } from "react";
import { Outlet, useLocation, type Location } from "react-router";
import { useAgents } from "../features/agents/hooks";
import { CONFIGURE_PAGES } from "../features/configure/pages";
import { useHealth, usePrompts } from "../lib/hooks";
import { useSoundEnabled } from "../lib/sound";
import { useTheme } from "../lib/theme";
import { useScrollbars } from "../ui";
import { APP_NAME } from "./brand";
import { BrandMark } from "./BrandMark";
import { withModuleTabs } from "./modules";
import { NavTabs, type Tab } from "./NavTabs";
import { useLook } from "./look";
import { useNavLayout } from "./navLayout";
import { RailSidebar } from "./RailSidebar";
import { currentTab, sidebarItems, sidebarPages, sidebarSpaces, spaceOf, type Branch } from "./sidebar";
import { appStatus, type AppStatus } from "./status";
import { useSignOut } from "./session";

const TABS: Tab[] = [
  { to: "/", label: "Overview", icon: <House />, end: true, group: "Workspace" },
  { to: "/playground", label: "Playground", icon: <Comments />, group: "Workspace" },
  { to: "/agents", label: "Agents", icon: <Persons />, group: "Workspace" },
  { to: "/audio", label: "Audio", icon: <Microphone />, group: "Workspace" },
  { to: "/prompts", label: "Prompts", icon: <FileText />, group: "Workspace" },
  { to: "/usage", label: "Usage", icon: <ChartColumn />, group: "Workspace" },
  { to: "/configure", label: "Configure", icon: <Gear />, group: "Settings" },
];

// Modules' tabs (./modules.ts) go just before Settings; TABS keep their order.
const NAV = withModuleTabs(TABS);
const SPACES = sidebarSpaces(NAV, CONFIGURE_PAGES, { workspace: <House />, configure: <Gear /> });

/**
 * The account's menu (pui's UserMenu) behind its avatar: in the header, or at the foot of the
 * sidebar's rail, opening toward the page. One access key signs everyone in, so the identity
 * is the key's, shared by every browser; then sounds, the API reference outside
 * production, the light/dark/system switch, and sign out.
 */
function AccountMenu({ placement }: { placement: "header" | "rail" }) {
  const signOut = useSignOut();
  const [theme, setTheme] = useTheme();
  const [sound, toggleSound] = useSoundEnabled();
  // The API only serves /api/docs outside production.
  const docs = useHealth().data?.environment !== "production";
  return (
    <UserMenu
      user={{ name: "Access key", email: "One key signs everyone in." }}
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
        <NavTabs tabs={NAV} />
      </div>
    </header>
  );
}

/**
 * The sidebar layout's column (`RailSidebar`): a rail with the brand, the Workspace and
 * Configure spaces, and the status and the account at its foot; beside it the space's pages
 * in pui's NavSidebar, where Agents and Prompts fold open to each agent and prompt. Its rows
 * are links, and the URL picks the current one.
 */
function Sidebar() {
  const location = useLocation();
  const { pathname } = location;
  const running = useHealth().data?.worker?.running;
  const agents = useAgents().data;
  const prompts = usePrompts().data;
  // The rail shows a space without leaving the page; any navigation (Back too: each one is a
  // new location) shows the page's own space again.
  const [picked, setPicked] = useState<{ id: string; at: Location }>();
  const id = picked?.at === location ? picked.id : spaceOf(pathname);
  const space = SPACES.find((s) => s.id === id) ?? SPACES[0];

  const branches: Record<string, Branch> =
    space.id === "workspace"
      ? {
          "/agents": {
            items: (agents ?? []).map((a) => ({ href: `/agents/${a.id}`, label: a.name, badge: a.runs || undefined })),
            add: { href: "/agents?new", label: "New agent", icon: <Plus /> },
          },
          "/prompts": {
            items: (prompts ?? []).map((p) => ({ href: `/prompts/${p.key}`, label: p.name, badge: p.published_count || undefined })),
            add: { href: "/prompts?new", label: "New prompt", icon: <Plus /> },
          },
        }
      : {};
  const counts = { "/": running || undefined, "/agents": agents?.length, "/prompts": prompts?.length };

  return (
    <div className="app-sidebar">
      <RailSidebar
        spaces={SPACES}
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
        groups={[{ items: sidebarItems(space.pages, counts, branches) }]}
        current={currentTab(sidebarPages(space.pages, branches), pathname)}
      />
    </div>
  );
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
            <Outlet />
          </main>
        </div>
      </div>
    </div>
  );
}
