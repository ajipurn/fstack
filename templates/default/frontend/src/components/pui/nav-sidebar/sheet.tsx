"use client";

import type { ReactNode } from "react";
import { Drawer } from "@base-ui/react/drawer";
import { usePuiPortalProps } from "../theme/theme";
import "../lib/pui-foundation.css";
import s from "./sheet.module.css";

export interface NavSidebarSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The edge it slides in from. */
  side?: "left" | "right";
  /** The element the sheet and its backdrop cover, instead of the viewport. It needs `position: relative`. */
  container?: HTMLElement | null;
  /** The sheet's accessible name. */
  label?: string;
  /** The sidebar, usually `<NavSidebar onClose={…} />`. It fills the sheet. */
  children: ReactNode;
}

/**
 * The sidebar as a sheet for small screens, on Base UI's drawer: focus trap, Escape, swipe to close and scroll lock come
 * built in. Opening focuses its first control; closing returns focus to what opened it.
 */
export function NavSidebarSheet({ open, onOpenChange, side = "left", container, label = "Navigation", children }: NavSidebarSheetProps) {
  const portal = usePuiPortalProps();
  const contained = container ? "" : undefined;
  return (
    <Drawer.Root swipeDirection={side} open={open} onOpenChange={(next) => onOpenChange(next)}>
      <Drawer.Portal {...portal} container={container ?? undefined}>
        <Drawer.Backdrop data-side={side} data-contained={contained} className={s.backdrop} />
        <Drawer.Viewport data-side={side} data-contained={contained} className={s.viewport}>
          {/* Base UI's drawer focuses the popup itself unless told to move on to its first control. */}
          <Drawer.Popup data-side={side} initialFocus className={s.popup}>
            <Drawer.Title className={s.title}>{label}</Drawer.Title>
            {children}
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
