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
import { DropdownMenu } from "pui/dropdown-menu";
import { NavSidebar } from "pui/nav-sidebar";
import { StatCard } from "pui/stat-card";
import { Tooltip } from "pui/tooltip";
import { Outlet, useLocation } from "react-router";
import { useHealth, useSettings } from "../lib/hooks";
import { useMediaQuery } from "../lib/media";
import { useSoundEnabled } from "../lib/sound";
import { useTheme } from "../lib/theme";
import { Dot } from "../ui";
import { APP_NAME } from "./brand";
import { BrandMark } from "./BrandMark";
import { withModuleTabs } from "./modules";
import { NavTabs, type Tab } from "./NavTabs";
import { currentTab, sidebarNav } from "./sidebar";
import { appStatus } from "./status";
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
const SIDEBAR = sidebarNav(NAV);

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
    <DropdownMenu
      side={inSidebar ? "top" : "bottom"}
      align={inSidebar ? "start" : "end"}
      trigger={
        inSidebar ? (
          <button type="button" className="account-card" aria-label="Account">
            {avatar}
            <span className="min-w-0 flex-1 text-left">
              <span className="block truncate text-sm font-medium text-ink">Access key</span>
              <span className="block truncate text-2xs text-muted">Signed in</span>
            </span>
            <ChevronsExpandVertical className="account-card-chevron" width={14} height={14} />
          </button>
        ) : (
          <button type="button" className="account-trigger" aria-label="Account">
            {avatar}
          </button>
        )
      }
      items={[
        // How this browser is signed in: shown first, never chosen (arrow keys and typeahead skip disabled items).
        { label: "Signed in with access key", disabled: true },
        { label: "A new key signs every browser out.", disabled: true },
        {
          separatorBefore: true,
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
        { separatorBefore: true, label: "Sign out", icon: <ArrowRightFromSquare />, onSelect: () => signOut.mutate() },
      ]}
    />
  );
}

/**
 * The API's environment and the background worker in one dot (`/api/health`, `appStatus`): a
 * pill in the header, with the details in its tooltip.
 */
function StatusPill() {
  const status = appStatus(useHealth());
  return (
    <Tooltip content={status.lines.map((line) => <div key={line}>{line}</div>)} side="bottom">
      <span className="app-status" tabIndex={0} role="img" aria-label={`${status.label}: ${status.lines.join(" ")}`}>
        <span className="app-status-dot">
          <Dot tone={status.tone} pulse={status.pulse} />
        </span>
        <span className="truncate">{status.label}</span>
      </span>
    </Tooltip>
  );
}

/** The same status as the sidebar's footer row (pui's StatCard): environment left, worker right. */
function StatusCard() {
  const status = appStatus(useHealth());
  return (
    <StatCard
      aria-label={`${status.label}: ${status.lines.join(" ")}`}
      title={status.lines.join("\n")}
      icon={<Dot tone={status.tone} pulse={status.pulse} />}
      label={status.label}
      value={status.value}
    />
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
          <StatusPill />
          <AccountMenu />
        </div>
        <NavTabs tabs={NAV} />
      </div>
    </header>
  );
}

/** The workspace down the left edge (pui's NavSidebar): brand, the nav's groups, Settings
 *  pinned above the footer, then the status and the account. */
function Sidebar() {
  const { pathname } = useLocation();
  return (
    <aside className="app-sidebar">
      <NavSidebar
        label="Main"
        current={currentTab(NAV, pathname)}
        header={
          <a href="/" className="sidebar-brand">
            <BrandMark size="md" />
            <span className="min-w-0 flex-1 truncate text-sm font-semibold tracking-[-0.01em] text-ink">{APP_NAME}</span>
          </a>
        }
        groups={SIDEBAR.groups}
        secondary={SIDEBAR.secondary}
        footer={
          <>
            <StatusCard />
            <AccountMenu inSidebar />
          </>
        }
      />
    </aside>
  );
}

export function AppShell() {
  const { pathname } = useLocation();
  // Configure → Layout picks it for the workspace; below `md` a sidebar folds into the header.
  const position = useSettings().data?.nav_position ?? "side";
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
