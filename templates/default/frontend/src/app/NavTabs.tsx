import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router";
import type { Branch } from "./sidebar";

/** `group` labels a run of tabs in the sidebar, and `useBranch`, a React hook, gives the tab's
 *  sidebar row a count or the pages it folds open to (`Branch`); the header ignores both. */
export type Tab = { to: string; label: string; icon?: ReactNode; end?: boolean; group?: string; useBranch?: () => Branch };

type Box = { x: number; y: number; w: number; h: number };
type Hover = { box: Box; visible: boolean; instant: boolean };

function measure(container: HTMLElement, el: HTMLElement | null): Box | null {
  if (!el) return null;
  const a = container.getBoundingClientRect();
  const b = el.getBoundingClientRect();
  return { x: b.left - a.left + container.scrollLeft, y: b.top - a.top + container.scrollTop, w: b.width, h: b.height };
}

/** Horizontal: the pill slides along x, the underline sits 10px in from each side.
 *  Vertical: both slide along y and span the full width; the indicator is a raised chip. */
function hoverStyle(box: Box): CSSProperties {
  return { width: box.w, transform: `translateX(${box.x}px)` };
}

function indicatorStyle(box: Box | null): CSSProperties {
  if (!box) return { width: 0 };
  return { width: box.w - 20, transform: `translateX(${box.x + 10}px)` };
}

/**
 * Clerk-style navigation, as a tab row in the header or a list in the sidebar. A hover
 * pill glides between items (it fades in where the pointer enters, then slides); the
 * active indicator springs to the current route. Each is one element animating
 * transform + size — interruptible.
 */
export function NavTabs({ tabs }: { tabs: Tab[] }) {
  const ref = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  const [active, setActive] = useState<Box | null>(null);
  const [settled, setSettled] = useState(false);
  const [hover, setHover] = useState<Hover | null>(null);

  useLayoutEffect(() => {
    const nav = ref.current;
    if (!nav) return;
    const update = () => setActive(measure(nav, nav.querySelector<HTMLElement>('[aria-current="page"]')));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(nav);
    void document.fonts?.ready.then(update);
    return () => observer.disconnect();
  }, [pathname]);

  // The first position snaps; every change after that animates.
  useLayoutEffect(() => {
    if (!active || settled) return;
    const frame = requestAnimationFrame(() => setSettled(true));
    return () => cancelAnimationFrame(frame);
  }, [active, settled]);

  function enter(event: PointerEvent<HTMLAnchorElement>) {
    const nav = ref.current;
    const box = nav && measure(nav, event.currentTarget);
    if (box) setHover((prev) => ({ box, visible: true, instant: !prev?.visible }));
  }

  return (
    <nav
      ref={ref}
      className="nav-tabs"
      aria-label="Main"
      onPointerLeave={() => setHover((prev) => prev && { ...prev, visible: false })}
    >
      <span
        className="nav-hover"
        aria-hidden="true"
        data-visible={hover?.visible ? "" : undefined}
        data-instant={hover?.instant ? "" : undefined}
        style={hover ? hoverStyle(hover.box) : undefined}
      />
      {tabs.map((tab) => (
        <NavLink key={tab.to} to={tab.to} end={tab.end} className="nav-tab" onPointerEnter={enter}>
          {tab.icon}
          <span className="truncate">{tab.label}</span>
        </NavLink>
      ))}
      <span
        className="nav-indicator"
        aria-hidden="true"
        data-instant={settled ? undefined : ""}
        style={indicatorStyle(active)}
      />
    </nav>
  );
}
