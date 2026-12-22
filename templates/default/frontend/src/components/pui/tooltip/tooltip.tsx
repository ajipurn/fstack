"use client";

import { useEffect, useRef, useState, type ComponentPropsWithRef, type ReactNode, type ReactElement } from "react";
import * as Hint from "@radix-ui/react-tooltip";
import { usePuiPortalProps } from "../theme/theme";
import "../lib/pui-foundation.css";
import s from "./tooltip.module.css";

export interface TooltipProps extends Omit<ComponentPropsWithRef<typeof Hint.Trigger>, "children" | "asChild" | "content"> {
  children: ReactElement;
  content: ReactNode;
  disabled?: boolean;
  closeOnClick?: boolean;
  side?: "top" | "bottom" | "left" | "right";
  delayDuration?: number;
  contentClassName?: string;
}

// Share the skip-delay window across standalone tooltips, including adjacent toolbar buttons.
let warmUntil = 0;
export function Tooltip({
  children, content, disabled, closeOnClick = true, side = "top", delayDuration = 250,
  onPointerDown, onPointerMove, onClick, onFocus, contentClassName, ...props
}: TooltipProps) {
  const [open, setOpen] = useState(false);
  const [instant, setInstant] = useState(false);
  const lock = useRef(false);
  const pressed = useRef<HTMLElement | null>(null);
  const portal = usePuiPortalProps();
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  // Radix requests dismissal synchronously from both pointerdown and click.
  // Keep escape, blur and outside interaction independent of those events.
  function keepThroughEvent() {
    lock.current = true;
    queueMicrotask(() => { lock.current = false; });
  }
  function change(next: boolean) {
    if (disabled || lock.current) return;
    if (!next && open) warmUntil = Date.now() + 300;
    setOpen(next);
  }
  return (
    <Hint.Provider delayDuration={delayDuration}>
      <Hint.Root open={!disabled && open} onOpenChange={change}>
        <Hint.Trigger asChild {...props}
          onPointerMove={(event) => {
            onPointerMove?.(event);
            if (disabled || event.defaultPrevented || event.pointerType === "touch" || open) return;
            const skip = Date.now() < warmUntil;
            setInstant(skip);
            if (skip) setOpen(true);
          }}
          onPointerDown={(event) => {
            onPointerDown?.(event);
            pressed.current = event.currentTarget;
            if (!closeOnClick) keepThroughEvent();
          }}
          onClick={(event) => { onClick?.(event); if (!closeOnClick) keepThroughEvent(); }}
          onFocus={(event) => {
            onFocus?.(event);
            if (!event.currentTarget.matches(":focus-visible")) keepThroughEvent();
            setInstant(true);
          }}>
          {children}
        </Hint.Trigger>
        <Hint.Portal>
          <Hint.Content {...portal} side={side} sideOffset={6} collisionPadding={10} data-slot="tooltip"
            onPointerDownOutside={(event) => {
              if (!closeOnClick && event.target instanceof Node && pressed.current?.contains(event.target)) {
                event.preventDefault();
              }
            }}
            data-instant={instant || undefined} className={[s.tip, contentClassName].filter(Boolean).join(" ")}>
            {content}
          </Hint.Content>
        </Hint.Portal>
      </Hint.Root>
    </Hint.Provider>
  );
}
export default Tooltip;
