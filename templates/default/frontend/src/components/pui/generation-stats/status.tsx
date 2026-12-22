import { useState } from "react";
import { TextShimmer } from "../lib/text-shimmer";
import { useReducedMotion } from "../lib/use-reduced-motion";
import type { GenerationStatus } from "./types";
import styles from "./generation-stats.module.css";

function StatusIcon({ status, draw }: { status: GenerationStatus; draw: boolean }) {
  switch (status) {
    case "waiting":
    case "streaming":
      return (
        <svg className={styles.spinner} width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity=".22" strokeWidth="2" />
          <path d="M8 2a6 6 0 0 1 6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
    case "done":
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path className={draw ? styles.check : undefined} d="M3.25 8.5 6.5 11.75 12.75 4.75" pathLength="1" strokeDasharray="1 1" strokeDashoffset="0" />
        </svg>
      );
    case "error":
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="10" />
          <line x1="12" x2="12" y1="8" y2="12" />
          <line x1="12" x2="12.01" y1="16" y2="16" />
        </svg>
      );
    case "stopped":
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <rect x="4" y="4" width="8" height="8" rx="1.5" />
        </svg>
      );
    case "idle":
      return null;
  }
}

interface Item {
  id: number;
  status: GenerationStatus;
  label: string;
  phase: "rest" | "enter" | "exit";
}

/**
 * The status icon and word. A new status crossfades in once: the old one fades out in 100ms while the new one
 * fades in over 160ms with a 2px rise, in the same spot. The done check draws itself as it arrives.
 */
export function StatusSwap({ status, label }: { status: GenerationStatus; label: string }) {
  const reduced = useReducedMotion();
  const [items, setItems] = useState<Item[]>(() => [{ id: 0, status, label, phase: "rest" }]);
  const current = items[items.length - 1];
  if (current.status !== status) {
    const next: Item = { id: current.id + 1, status, label, phase: reduced ? "rest" : "enter" };
    setItems(reduced ? [next] : [...items.filter((i) => i.phase !== "exit"), next].map((i) => (i === next ? i : { ...i, phase: "exit" })));
  } else if (current.label !== label) {
    setItems(items.map((i) => (i === current ? { ...i, label } : i)));
  }

  const drop = (id: number) => setItems((all) => all.filter((i) => i.id !== id));
  return items.map((item) => (
    <span
      key={item.id}
      className={styles.statusInner}
      data-phase={item.phase}
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget && item.phase === "exit") drop(item.id);
      }}
    >
      <span className={styles.statusIcon} data-status={item.status}>
        <StatusIcon status={item.status} draw={item.phase === "enter"} />
      </span>
      {item.status === "waiting" || item.status === "streaming" ? (
        <TextShimmer className={styles.statusLabel}>{item.label}</TextShimmer>
      ) : (
        <span className={styles.statusLabel}>{item.label}</span>
      )}
    </span>
  ));
}
