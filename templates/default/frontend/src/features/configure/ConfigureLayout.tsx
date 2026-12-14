import { Navigate, NavLink, Outlet } from "react-router";
import { canOpen } from "../../app/access";
import { useNavLayout } from "../../app/navLayout";
import { usePermissions } from "../../app/session";
import { CONFIGURE_PAGES } from "./pages";

/** The Configure pages the signed-in role can open. */
function useConfigurePages() {
  const held = usePermissions();
  return CONFIGURE_PAGES.filter((page) => canOpen(`/configure/${page.to}`, held));
}

/** /configure itself: the first of its pages the role can open. */
export function ConfigureIndex() {
  return <Navigate to={useConfigurePages()[0]?.to ?? "appearance"} replace />;
}

export function ConfigureLayout() {
  const pages = useConfigurePages();
  // The sidebar's Configure space lists these pages already.
  if (useNavLayout() === "side") return <Outlet />;
  return (
    <div className="grid grid-cols-1 gap-8 md:grid-cols-[12rem_minmax(0,1fr)]">
      <aside className="md:sticky md:top-[calc(var(--shell-top)+1.75rem)] md:self-start">
        <div className="mb-2 px-2 text-xs font-medium text-muted">Configure</div>
        <nav className="subnav">
          {pages.map((item) => (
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
