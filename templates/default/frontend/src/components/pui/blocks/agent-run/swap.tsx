import type { ReactNode } from "react";
import { Swap as Crossfade } from "../../lib/swap";
import styles from "./agent-run.module.css";

/**
 * Crossfades a label when `swapKey` changes: the old one fades out in 100ms while the new one fades in from 2px
 * below in 160ms, and the slot's width follows the new label on the spring.
 */
export function Swap({ swapKey, children, className }: { swapKey: string; children: ReactNode; className?: string }) {
  return (
    <Crossfade
      swapKey={swapKey}
      className={className ? `${styles.swap} ${className}` : styles.swap}
      itemClassName={styles.swapItem}
      order="enter-first"
      width={{ omega: 26, eps: 0.15 }}
    >
      {children}
    </Crossfade>
  );
}
