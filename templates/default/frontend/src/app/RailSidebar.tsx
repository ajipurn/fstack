import { LayoutSideContentLeft } from "../ui/icons";
import { NavSidebar, type NavSidebarGroup } from "@/components/pui/nav-sidebar/nav-sidebar";
import { Tooltip } from "@/components/pui/tooltip/tooltip";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { SidebarGlide } from "./SidebarGlide";

type Props = {
  /** The rail's spaces; the one named by `space` titles the panel. */
  spaces: { id: string; label: string; icon: ReactNode }[];
  space: string;
  onSpaceChange: (id: string) => void;
  /** The rail's top, while the panel shows; a "Show panel" button takes its place while hidden. */
  brand: ReactNode;
  /** The rail's foot. */
  foot: ReactNode;
  /** The panel: pui's NavSidebar, with its rows and the current one. */
  groups: NavSidebarGroup[];
  current?: string;
};

/** A typed "[" outside a field, with no modifier. */
function isToggleKey(event: KeyboardEvent) {
  const target = event.target;
  const typing = target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
  return event.key === "[" && !typing && !event.isComposing && !event.metaKey && !event.ctrlKey && !event.altKey && !event.defaultPrevented;
}

/**
 * The sidebar layout's column, after pui's ResourceSidebar: a rail of spaces on the shell's
 * ground, and beside it a panel (pui's NavSidebar) that folds away from its header, with "[",
 * and comes back from the rail.
 */
export function RailSidebar({ spaces, space, onSpaceChange, brand, foot, groups, current }: Props) {
  const [open, setOpen] = useState(true);
  const showRef = useRef<HTMLButtonElement>(null);
  const hideRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // NavSidebar's scrolling list (its second part, after the header), where the glide lives.
  const [list, setList] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setList(panelRef.current?.querySelector<HTMLElement>("nav > :nth-child(2)") ?? null), []);
  const title = spaces.find((s) => s.id === space)?.label ?? "";

  // The pressed button goes away, so focus moves to the one that takes its place, without
  // scrolling: the panel is still opening, and a scroll would slide the rail out of view.
  const fold = (next: boolean, refocus = false) => {
    setOpen(next);
    if (refocus) requestAnimationFrame(() => (next ? hideRef : showRef).current?.focus({ preventScroll: true }));
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isToggleKey(event)) return;
      event.preventDefault();
      setOpen((was) => !was);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="side-card">
      <nav aria-label="Spaces" className="rail">
        <div className="rail-top">
          {open ? (
            brand
          ) : (
            <Tooltip content="Show panel · [" side="right">
              <button ref={showRef} type="button" aria-label="Show panel" aria-expanded={false} onClick={() => fold(true, true)} className="rail-button rail-show">
                <LayoutSideContentLeft aria-hidden />
              </button>
            </Tooltip>
          )}
        </div>
        <ul className="rail-list">
          {spaces.map((item) => (
            <li key={item.id}>
              <Tooltip content={item.label} side="right">
                <button
                  type="button"
                  aria-label={item.label}
                  aria-current={item.id === space ? "page" : undefined}
                  onClick={() => {
                    // Choosing a space always shows its panel.
                    onSpaceChange(item.id);
                    if (!open) fold(true);
                  }}
                  className="rail-button"
                >
                  {item.icon}
                </button>
              </Tooltip>
            </li>
          ))}
        </ul>
        <div className="rail-foot">{foot}</div>
      </nav>
      {/* The dock's width moves between 0 and the panel's; the panel keeps its width inside. */}
      <div className="side-dock" data-open={open ? "" : undefined}>
        <div ref={panelRef} className="side-panel" inert={!open}>
          <NavSidebar
            label={title}
            header={<span className="side-panel-title">{title}</span>}
            onHide={() => fold(false, true)}
            hideButtonRef={hideRef}
            groups={groups}
            current={current}
          />
          {/* Per space: another space's rows start with no highlight left over. */}
          {list && <SidebarGlide key={space} list={list} current={current} />}
        </div>
      </div>
    </div>
  );
}
