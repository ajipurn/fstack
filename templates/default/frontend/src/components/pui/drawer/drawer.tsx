"use client";

import { useDrag } from "../lib/use-drag";
import { createContext, useContext, useEffect, useRef, type ComponentPropsWithRef, type ReactNode, type PointerEvent } from "react";
import * as Panel from "@radix-ui/react-dialog";
import { IconX } from "@tabler/icons-react";
import { IconButton } from "../button/button";
import { usePuiPortalProps } from "../theme/theme";
import { overlayScrollbars } from "../lib/overlay-scrollbars";
import { useOverlayFocus } from "../lib/use-overlay-focus";
import { useControllable } from "../lib/use-controllable";
import "../lib/pui-foundation.css";
import s from "./drawer.module.css";

export function useDrawerItem<T>(item: T | null | undefined) {
  const last = useRef(item);
  useEffect(() => { if (item != null) last.current = item; }, [item]);
  return item ?? last.current;
}

const DrawerContext = createContext({ modal: true, close: () => {} });

export function Drawer({ open, defaultOpen = false, onOpenChange, modal = true, ...props }: Panel.DialogProps) {
  const [visible, setVisible] = useControllable(open, defaultOpen, onOpenChange);
  return (
    <DrawerContext value={{ modal, close: () => setVisible(false) }}>
      <Panel.Root {...props} open={visible} modal={modal} onOpenChange={setVisible} />
    </DrawerContext>
  );
}
export default Drawer;
export const DrawerTrigger = Panel.Trigger;
export const DrawerClose = Panel.Close;

export interface DrawerContentProps extends ComponentPropsWithRef<typeof Panel.Content> {
  title: string;
  description?: string;
  children: ReactNode;
  side?: "left" | "right" | "top" | "bottom";
  container?: HTMLElement | null;
  width?: number | string;
  actions?: ReactNode;
  closeLabel?: string;
}

export function DrawerContent({
  title, description, actions, children, side = "right", container, width, closeLabel = "Close",
  className, style, onOpenAutoFocus, onCloseAutoFocus, ...props
}: DrawerContentProps) {
  const { modal, close } = useContext(DrawerContext);
  const focus = useOverlayFocus(modal, onOpenAutoFocus, onCloseAutoFocus);
  const portal = usePuiPortalProps();
  const lateral = side === "left" || side === "right";
  const direction = side === "right" || side === "bottom" ? 1 : -1;
  const startDrag = useDrag();

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    const panel = event.currentTarget.closest<HTMLElement>('[data-slot="drawer"]');
    if (!panel) return;
    const from = lateral ? event.clientX : event.clientY;
    const distance = (x: number, y: number) => direction * ((lateral ? x : y) - from);
    panel.style.removeProperty("--_drag");
    panel.dataset.dragging = "";
    startDrag(event, {
      onMove: ({ x, y }) => {
        const offset = direction * Math.max(0, distance(x, y));
        panel.style.setProperty("--_drag", offset + "px");
      },
      onEnd: (up, canceled) => {
        delete panel.dataset.dragging;
        const threshold = (lateral ? panel.offsetWidth : panel.offsetHeight) / 3;
        if (!canceled && distance(up.clientX, up.clientY) >= threshold) close();
        else panel.style.removeProperty("--_drag");
      },
    });
  }

  return (
    <Panel.Portal container={container}>
      <Panel.Overlay {...portal} data-contained={!!container || undefined} className={s.shade} data-slot="drawer-overlay" />
      <Panel.Content
        {...portal} {...focus} aria-modal={modal || undefined} {...(!description && { "aria-describedby": undefined })}
        {...props} className={[s.panel, className].filter(Boolean).join(" ")}
        data-slot="drawer" data-side={side} data-contained={!!container || undefined}
        style={{ ...portal.style, width: lateral ? width : undefined, ...style }}
      >
        <header className={s.header}>
          <div data-slot="drag-handle" className={s.handle} onPointerDown={begin}>
            <Panel.Title className={s.title}>{title}</Panel.Title>
            {description && <Panel.Description className={s.description}>{description}</Panel.Description>}
          </div>
          {actions && <div data-slot="actions" className={s.actions}>{actions}</div>}
          <DrawerClose asChild>
            <IconButton variant="ghost" size="sm" aria-label={closeLabel}><IconX size="var(--_pui-icon)" aria-hidden /></IconButton>
          </DrawerClose>
        </header>
        <div data-slot="body" className={s.body}>
          <div ref={overlayScrollbars} className={s.viewport}>{children}</div>
        </div>
      </Panel.Content>
    </Panel.Portal>
  );
}
