import {
  ArrowRightFromSquare,
  ArrowUpRightFromSquare,
  ChartColumn,
  ChevronsExpandVertical,
  Comments,
  FileText,
  Gear,
  House,
  Microphone,
  Moon,
  Person,
  Persons,
  Sun,
  Volume,
  VolumeXmark,
} from "@gravity-ui/icons";
import { Outlet, useLocation } from "react-router";
import { useHealth, useSettings } from "../lib/hooks";
import { useMediaQuery } from "../lib/media";
import { useSoundEnabled } from "../lib/sound";
import { useTheme } from "../lib/theme";
import { Dot, Focusable, Menu, PlainButton, Tooltip } from "../ui";
import { APP_NAME } from "./brand";
import { BrandMark } from "./BrandMark";
import { withModuleTabs } from "./modules";
import { NavTabs, type Tab } from "./NavTabs";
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

const ENVIRONMENT: Record<string, string> = { production: "Production", development: "Development", test: "Test" };

function AccountMenu({ inSidebar }: { inSidebar?: boolean }) {
  const signOut = useSignOut();
  const [theme, toggleTheme] = useTheme();
  const [sound, toggleSound] = useSoundEnabled();
  // The API only serves /api/docs outside production.
  const docs = useHealth().data?.environment !== "production";
  const avatar = (
    <span className="account-avatar" aria-hidden="true">
      <Person width={14} height={14} />
    </span>
  );
  return (
    <Menu
      side={inSidebar ? "top" : "bottom"}
      align={inSidebar ? "start" : "end"}
      trigger={
        inSidebar ? (
          <PlainButton className="account-card" aria-label="Account">
            {avatar}
            <span className="min-w-0 flex-1 text-left">
              <span className="block truncate text-sm font-medium text-ink">Access key</span>
              <span className="block truncate text-2xs text-muted">Signed in</span>
            </span>
            <ChevronsExpandVertical className="account-card-chevron" width={14} height={14} />
          </PlainButton>
        ) : (
          <PlainButton className="account-trigger" aria-label="Account">
            {avatar}
          </PlainButton>
        )
      }
      header={
        <div className="px-2 pb-2 pt-1.5">
          <div className="truncate text-sm font-medium">Signed in with access key</div>
          <div className="text-xs text-muted">A new key signs every browser out.</div>
        </div>
      }
      items={[
        { separator: true },
        {
          label: theme === "dark" ? "Light mode" : "Dark mode",
          icon: theme === "dark" ? <Sun /> : <Moon />,
          onSelect: toggleTheme,
        },
        {
          label: sound ? "Mute sounds" : "Enable sounds",
          icon: sound ? <VolumeXmark /> : <Volume />,
          onSelect: toggleSound,
        },
        ...(docs
          ? [
              {
                label: "API reference",
                icon: <ArrowUpRightFromSquare />,
                onSelect: () => window.open("/api/docs", "_blank", "noopener"),
              },
            ]
          : []),
        { separator: true },
        { label: "Sign out", icon: <ArrowRightFromSquare />, onSelect: () => signOut.mutate() },
      ]}
    />
  );
}

/**
 * Whether a background worker is running (`/api/health`): a pill with a dot in the header, a
 * row like a nav item's in the sidebar's foot. The counts live in the tooltip.
 */
function WorkerStatus({ side, inSidebar }: { side: "bottom" | "top"; inSidebar?: boolean }) {
  const worker = useHealth().data?.worker;
  if (!worker) return null;
  const detail = worker.online
    ? `${worker.workers} online · ${worker.queued} queued · ${worker.running} running`
    : "Offline. Start it with uv run tasks.py worker";
  return (
    <Tooltip content={detail} side={side}>
      <Focusable>
        <span
          className="worker-status"
          data-in-sidebar={inSidebar ? "" : undefined}
          tabIndex={0}
          role="img"
          aria-label={`Worker ${worker.online ? "online" : "offline"}: ${detail}`}
        >
          <span className="worker-status-dot">
            <Dot tone={worker.online ? "ok" : "neutral"} pulse={worker.online} />
          </span>
          Worker
          {inSidebar && <span className="worker-status-note">{worker.online ? "online" : "offline"}</span>}
        </span>
      </Focusable>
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
          <WorkerStatus side="bottom" />
          <AccountMenu />
        </div>
        <NavTabs tabs={NAV} />
      </div>
    </header>
  );
}

/** The workspace down the left edge: brand and environment, grouped tabs, the account. */
function Sidebar() {
  const health = useHealth();
  const environment = health.data?.environment;
  return (
    <aside className="app-sidebar">
      <a href="/" className="sidebar-brand">
        <BrandMark size="md" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold tracking-[-0.01em] text-ink">{APP_NAME}</span>
          <span className="flex items-center gap-1.5 text-2xs text-muted">
            <Dot tone={health.isError ? "danger" : environment ? "ok" : "neutral"} />
            <span className="truncate">{environment ? (ENVIRONMENT[environment] ?? environment) : "Connecting…"}</span>
          </span>
        </span>
      </a>
      <NavTabs tabs={NAV} orientation="vertical" />
      <div className="sidebar-foot">
        <WorkerStatus side="top" inSidebar />
        <AccountMenu inSidebar />
      </div>
    </aside>
  );
}

export function AppShell() {
  const { pathname } = useLocation();
  // Configure → Layout picks it for the workspace; below `md` a sidebar folds into the header.
  const position = useSettings().data?.nav_position ?? "top";
  const wide = useMediaQuery("(min-width: 48rem)");
  const nav = position === "side" && wide ? "side" : "top";
  const section = pathname.split("/")[1] ?? "";
  // Only the bar swaps when the layout changes: the page in .app-content stays mounted.
  return (
    <div className="app-shell" data-nav={nav}>
      {nav === "side" ? <Sidebar /> : <Header />}
      <div className="app-content">
        <main key={section} className="page route-enter">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
