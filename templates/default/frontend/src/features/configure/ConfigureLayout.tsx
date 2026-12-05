import { LayoutSideContentLeft, PlugConnection, TagDollar } from "@gravity-ui/icons";
import { NavLink, Outlet } from "react-router";
import { MODULE_CONFIGURE } from "../../app/modules";
import { cues } from "../../lib/sound";

const ITEMS = [
  { to: "providers", label: "Providers", icon: <PlugConnection /> },
  { to: "models", label: "Models & pricing", icon: <TagDollar /> },
  { to: "layout", label: "Layout", icon: <LayoutSideContentLeft /> },
];

// Modules' pages (app/modules.ts): the router reads the same list, so an item and its route
// can't drift apart.
const NAV_ITEMS = [...ITEMS, ...MODULE_CONFIGURE];

export function ConfigureLayout() {
  return (
    <div className="grid grid-cols-1 gap-8 md:grid-cols-[12rem_minmax(0,1fr)]">
      <aside className="md:sticky md:top-[calc(var(--shell-top)+1.75rem)] md:self-start">
        <div className="mb-2 px-2 text-xs font-medium text-muted">Configure</div>
        <nav className="subnav">
          {NAV_ITEMS.map((item) => (
            <NavLink key={item.to} to={item.to} className="subnav-item" {...cues.hover}>
              {item.icon}
              {item.label}
            </NavLink>
          ))}
        </nav>
      </aside>
      <div className="min-w-0">
        <Outlet />
      </div>
    </div>
  );
}
