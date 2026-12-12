import { NavLink, Outlet } from "react-router";
import { useNavLayout } from "../../app/navLayout";
import { CONFIGURE_PAGES } from "./pages";

export function ConfigureLayout() {
  // The sidebar's Configure space lists these pages already.
  if (useNavLayout() === "side") return <Outlet />;
  return (
    <div className="grid grid-cols-1 gap-8 md:grid-cols-[12rem_minmax(0,1fr)]">
      <aside className="md:sticky md:top-[calc(var(--shell-top)+1.75rem)] md:self-start">
        <div className="mb-2 px-2 text-xs font-medium text-muted">Configure</div>
        <nav className="subnav">
          {CONFIGURE_PAGES.map((item) => (
            <NavLink key={item.to} to={item.to} className="subnav-item">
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
