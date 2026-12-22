"use client";

import { useCallback, useRef, type ReactNode } from "react";
import { DismissableLayer } from "@radix-ui/react-dismissable-layer";
import { Popover } from "@base-ui/react/popover";
import { usePuiPortalProps } from "../theme/theme";
import s from "./date-popup.module.css";

export function DatePopup({ label, children, boundary, container, className }: {
  label: string; children: ReactNode; boundary?: HTMLElement | null; container?: HTMLElement | null; className?: string;
}) {
  const portal = usePuiPortalProps();
  const panel = useRef<HTMLDivElement>(null);
  // Collision handling can flip, align or shift the panel. Give the reveal clip the trigger's offset inside it.
  const follow = useCallback((node: HTMLDivElement | null) => {
    panel.current = node;
    const positioner = node?.parentElement;
    if (!node || !positioner) return;
    const sync = () => {
      const trigger = node.ownerDocument.querySelector(`[aria-controls="${CSS.escape(node.id)}"]`);
      if (!trigger) return;
      const anchor = trigger.getBoundingClientRect();
      const box = positioner.getBoundingClientRect();
      node.style.setProperty("--_anchor-x", anchor.left - box.left + "px");
      node.style.setProperty("--_anchor-y", anchor.top - box.top + "px");
    };
    // Even a clip far outside the panel can shift corner antialiasing, so the settled panel drops it.
    const settle = () => node.toggleAttribute("data-settled", !node.matches("[data-starting-style], [data-ending-style]")
      && getComputedStyle(node).getPropertyValue("--_pui-date-unfold").trim() === "0");
    const unfolded = (event: TransitionEvent) => {
      if (event.target === node && event.propertyName === "--_pui-date-unfold") settle();
    };
    // Measure each time the panel is placed, and once more as it starts to close.
    const observer = new MutationObserver((records) => {
      sync();
      if (records.some((record) => record.target === node)) settle();
    });
    observer.observe(positioner, { attributeFilter: ["style"] });
    observer.observe(node, { attributeFilter: ["data-starting-style", "data-ending-style"] });
    node.addEventListener("transitionend", unfolded);
    sync();
    settle();
    return () => {
      observer.disconnect();
      node.removeEventListener("transitionend", unfolded);
      panel.current = null;
    };
  }, []);
  return (
    <Popover.Portal container={container ?? undefined} style={{ display: "contents" }}>
      <Popover.Positioner className={s.position} sideOffset={6} align="start" positionMethod="fixed"
        collisionBoundary={boundary ?? undefined} collisionPadding={8}>
        {/* Register above any Radix modal so Escape reaches this popup first. */}
        <DismissableLayer asChild>
          <Popover.Popup {...portal} className={[s.panel, className].filter(Boolean).join(" ")} ref={follow}
            aria-label={label} data-slot="date-popup"
            initialFocus={() => panel.current?.querySelector<HTMLElement>('[data-day][tabindex="0"]') ?? true}>
            {children}
          </Popover.Popup>
        </DismissableLayer>
      </Popover.Positioner>
    </Popover.Portal>
  );
}
