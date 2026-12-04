import { LayoutSideContentLeft } from "@gravity-ui/icons";
import { NavLink, Outlet } from "react-router";
import { cues } from "../../lib/sound";

// The model is set in backend/.env (APP_LLM_*); what the dashboard configures goes here.
const ITEMS = [{ to: "layout", label: "Layout", icon: <LayoutSideContentLeft /> }];

export function ConfigureLayout() {
  return (
    <div className="grid gap-8 md:grid-cols-[12rem_minmax(0,1fr)]">
      <aside className="md:sticky md:top-[calc(var(--shell-top)+1.75rem)] md:self-start">
        <div className="mb-2 px-2 text-xs font-medium text-muted">Configure</div>
        <nav className="subnav">
          {ITEMS.map((item) => (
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
