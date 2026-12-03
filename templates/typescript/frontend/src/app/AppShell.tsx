import {
  ArrowRightFromSquare,
  ArrowUpRightFromSquare,
  ChartColumn,
  House,
  Moon,
  Person,
  Play,
  Sun,
  Volume,
  VolumeXmark,
} from "@gravity-ui/icons";
import { Outlet, useLocation } from "react-router";
import { useHealth } from "../lib/hooks";
import { useSoundEnabled } from "../lib/sound";
import { useTheme } from "../lib/theme";
import { Button, Menu, Tooltip } from "../ui";
import { APP_NAME } from "./brand";
import { BrandMark } from "./BrandMark";
import { NavTabs, type Tab } from "./NavTabs";
import { useSignOut } from "./session";

const TABS: Tab[] = [
  { to: "/", label: "Overview", icon: <House />, end: true, group: "Workspace" },
  { to: "/run", label: "Run", icon: <Play />, group: "Workspace" },
  { to: "/usage", label: "Usage", icon: <ChartColumn />, group: "Workspace" },
];


function AccountMenu() {
  const signOut = useSignOut();
  const [theme, toggleTheme] = useTheme();
  const [sound, toggleSound] = useSoundEnabled();
  const docs = useHealth().data?.environment === "development";
  const avatar = (
    <span className="account-avatar" aria-hidden="true">
      <Person width={14} height={14} />
    </span>
  );
  return (
    <Menu
      side="bottom"
      align="end"
      trigger={<button type="button" className="account-trigger" aria-label="Account">{avatar}</button>}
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
                label: "OpenAPI spec",
                icon: <ArrowUpRightFromSquare />,
                onSelect: () => window.open("/api/openapi.json", "_blank", "noopener"),
              },
            ]
          : []),
        { separator: true },
        { label: "Sign out", icon: <ArrowRightFromSquare />, onSelect: () => signOut.mutate() },
      ]}
    />
  );
}

function ThemeToggle({ side }: { side: "bottom" | "top" }) {
  const [theme, toggleTheme] = useTheme();
  return (
    <Tooltip content={theme === "dark" ? "Light mode" : "Dark mode"} side={side}>
      <Button variant="ghost" size="sm" icon onClick={toggleTheme} aria-label="Toggle theme">
        {theme === "dark" ? <Sun /> : <Moon />}
      </Button>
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
          <ThemeToggle side="bottom" />
          <AccountMenu />
        </div>
        <NavTabs tabs={TABS} />
      </div>
    </header>
  );
}

export function AppShell() {
  const { pathname } = useLocation();
  const section = pathname.split("/")[1] ?? "";
  return (
    <div className="app-shell" data-nav="top">
      <Header />
      <div className="app-content">
        <main key={section} className="page route-enter">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
