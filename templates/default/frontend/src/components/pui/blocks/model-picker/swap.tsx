import type { ReactNode } from "react";
import { Swap as Crossfade } from "../../lib/swap";
import { EASE } from "./motion";

interface SwapProps {
  /** Content identity: a new id crossfades the old content out and the new one in. */
  id: string;
  children: ReactNode;
  as?: "span" | "p";
  className?: string;
  /** Where the entering content starts, e.g. "translateY(3px)". */
  from: string;
  reduced: boolean;
}

/**
 * Crossfades content in place. The outgoing layer stays mounted (marked data-phase="exit" so CSS can
 * take it out of flow or stack it) while it fades in 100 ms; the incoming one fades in over 150 ms
 * and settles from `from`. Layers with no content render nothing.
 */
export function Swap({ id, children, as = "span", className, from, reduced }: SwapProps) {
  return (
    <Crossfade
      swapKey={id}
      bare
      as={as}
      itemClassName={className}
      reduced={reduced}
      onEnter={(el) => {
        el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: EASE });
        el.animate([{ transform: from }, { transform: "none" }], { duration: 180, easing: EASE });
      }}
      onExit={(el) => {
        const opacity = getComputedStyle(el).opacity;
        for (const a of el.getAnimations()) a.cancel();
        el.animate([{ opacity }, { opacity: 0 }], { duration: 100, easing: EASE, fill: "forwards" });
      }}
    >
      {children}
    </Crossfade>
  );
}
