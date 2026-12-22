"use client";

import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ElementType, type ReactNode, type RefObject } from "react";
import type { SpringConfig } from "../lib/spring";
import { useReducedMotion } from "../lib/use-reduced-motion";
import { SpringSet } from "./spring";
import "../lib/pui-foundation.css";
import styles from "./skeleton-morph.module.css";

/** The placeholder stretching to the content's box: critically damped, about 0.4s. */
const STRETCH: SpringConfig = { stiffness: 310, damping: 35 };
/** The shell easing to its new height; each new height starts it again from rest. */
const SHELL: SpringConfig = { stiffness: 300, damping: 34 };
/** The placeholder's fade once it starts stretching. */
const FADE = { duration: 360, delay: 60, easing: "cubic-bezier(0.22, 1, 0.36, 1)" } as const;
/** Reduced motion: no stretch, a short crossfade. */
const FADE_REDUCED = { duration: 100, delay: 0, easing: "ease-out" } as const;

/** Seconds from the first block resolving to the last, at most. */
const MAX_SPREAD = 0.4;

interface Region {
  loading: boolean;
  reduced: boolean;
  stagger: number;
  root: RefObject<HTMLElement | null>;
}

const RegionContext = createContext<Region>({ loading: false, reduced: false, stagger: 0.04, root: { current: null } });

export interface SkeletonMorphProps {
  /** While true, blocks show their skeletons and the region is aria-busy. */
  loading: boolean;
  /** The loaded layout, with each visible piece wrapped in a MorphBlock. */
  children: ReactNode;
  /** Seconds between blocks as they resolve in reading order. */
  stagger?: number;
  /** Status text read by screen readers while loading. */
  loadingLabel?: string;
  /** The root element. Style it as the card so its border follows the eased height. */
  as?: ElementType;
  className?: string;
  style?: CSSProperties;
}

const SHELL_STYLE: CSSProperties = { height: "auto" };

/** A loading region whose skeleton blocks become the real content, easing to its new height. */
export function SkeletonMorph({ loading, children, stagger = 0.04, loadingLabel = "Loading", as: Root = "div", className, style }: SkeletonMorphProps) {
  const reduced = useReducedMotion();
  const root = useRef<HTMLElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const region = useMemo(() => ({ loading, reduced, stagger, root }), [loading, reduced, stagger]);
  useShellEase(shell, inner, reduced);

  return (
    <Root ref={root} className={className ? `${styles.root} ${className}` : styles.root} style={style} aria-busy={loading || undefined}>
      <span className={styles.srOnly} role="status">
        {loading ? loadingLabel : ""}
      </span>
      <div ref={shell} className={styles.shell} style={SHELL_STYLE}>
        <div ref={inner} className={styles.inner}>
          <RegionContext.Provider value={region}>{children}</RegionContext.Provider>
        </div>
      </div>
    </Root>
  );
}

/**
 * Keeps the shell at the inner content's height, easing between heights on a spring and clipping while
 * it moves; at rest the shell goes back to auto height.
 */
function useShellEase(shell: RefObject<HTMLDivElement | null>, inner: RefObject<HTMLDivElement | null>, reduced: boolean) {
  const reducedRef = useRef(reduced);
  useLayoutEffect(() => {
    reducedRef.current = reduced;
  }, [reduced]);
  useLayoutEffect(() => {
    const el = shell.current;
    const content = inner.current;
    if (!el || !content) return;
    let height = content.offsetHeight;
    const spring = new SpringSet([height], SHELL, ([h], done) => {
      if (done) {
        el.removeAttribute("data-easing");
        el.style.height = "auto";
      } else el.style.height = `${h}px`;
    });
    const ro = new ResizeObserver(() => {
      const next = content.offsetHeight;
      if (next === height) return;
      height = next;
      if (reducedRef.current) {
        spring.stop();
        spring.x = [next];
        spring.v = [0];
        el.removeAttribute("data-easing");
        el.style.height = "auto";
        return;
      }
      el.setAttribute("data-easing", "");
      el.style.height = `${spring.x[0]}px`;
      spring.v = [0];
      spring.to([next]);
    });
    ro.observe(content);
    return () => {
      ro.disconnect();
      spring.stop();
    };
  }, [shell, inner]);
}

type BlockTag = "div" | "span" | "p" | "li" | "section" | "article" | "header" | "footer" | "h2" | "h3" | "h4";

export interface MorphBlockProps {
  /** The loaded content. It is not rendered while loading. */
  children?: ReactNode;
  /** Skeleton width. */
  width?: number | string;
  /** Skeleton height. Defaults to 12px, or the lines' height. */
  height?: number | string;
  /** Skeleton corner radius. circle makes a round avatar placeholder. */
  radius?: number | string | "circle";
  /** Shows a text skeleton with this many lines, each a bar centred in its line box; the last of several is shorter. */
  lines?: number;
  /** Line height of the text in px, so the skeleton is exactly as tall as the loaded text. */
  lineHeight?: number;
  /** The block element. */
  as?: BlockTag;
  className?: string;
  style?: CSSProperties;
}

const px = (v: number | string) => (typeof v === "number" ? `${v}px` : v);

/**
 * One piece of the layout: a size-matched skeleton while loading; on resolve the placeholder stretches to
 * the content's measured box and fades out under the content, in place.
 */
export function MorphBlock({ children, width = "100%", height, radius = "var(--pui-radius-sm)", lines, lineHeight = 20, as: Tag = "div", className, style }: MorphBlockProps) {
  const region = useContext(RegionContext);
  const [resolved, setResolved] = useState(!region.loading);
  const block = useRef<HTMLElement>(null);
  const placeholder = useRef<HTMLSpanElement>(null);
  // The skeleton's box at the moment it resolves: where the placeholder starts stretching from.
  const from = useRef<{ w: number; h: number } | null>(null);

  // Loading is immediate; resolving waits for this block's turn in reading order.
  useLayoutEffect(() => {
    if (region.loading) {
      setResolved(false);
      return;
    }
    const el = block.current;
    const root = region.root.current;
    if (!el || el.dataset.state === "content") return;
    const resolve = () => {
      const r = el.getBoundingClientRect();
      from.current = { w: r.width, h: r.height };
      setResolved(true);
    };
    // Reading order within the region; long regions squeeze the stagger so the last block starts by 0.4s.
    const blocks = root ? [...root.querySelectorAll("[data-state]")] : [el];
    const order = Math.max(0, blocks.indexOf(el));
    const step = Math.min(region.stagger, MAX_SPREAD / Math.max(1, blocks.length - 1));
    const delay = region.reduced ? 0 : order * step * 1000;
    if (delay === 0) {
      resolve();
      return;
    }
    const id = setTimeout(resolve, delay);
    return () => clearTimeout(id);
  }, [region.loading, region.reduced, region.stagger, region.root]);

  useLayoutEffect(() => {
    const el = block.current;
    const ph = placeholder.current;
    if (!el || !ph) return;
    if (!resolved) {
      // Only the fade: the pulse is a CSS animation on the same element and must keep running.
      for (const a of ph.getAnimations()) if (!(a instanceof CSSAnimation)) a.cancel();
      for (const p of ["width", "height", "opacity", "transform"]) ph.style.removeProperty(p);
      return;
    }
    const start = from.current;
    from.current = null;
    ph.style.transform = "none";
    if (!start) {
      // Rendered loaded: nothing to morph from.
      ph.style.opacity = "0";
      return;
    }
    const fade = region.reduced ? FADE_REDUCED : FADE;
    const anim = ph.animate([{ opacity: 1 }, { opacity: 0 }], { ...fade, fill: "both" });
    anim.onfinish = () => {
      ph.style.opacity = "0";
      anim.cancel();
    };
    ph.style.opacity = "1";
    if (region.reduced) {
      ph.style.width = ph.style.height = "100%";
      return () => anim.cancel();
    }
    const r = el.getBoundingClientRect();
    const stretch = new SpringSet([start.w, start.h], STRETCH, ([w, h]) => {
      ph.style.width = `${w}px`;
      ph.style.height = `${h}px`;
    });
    ph.style.width = `${start.w}px`;
    ph.style.height = `${start.h}px`;
    stretch.to([r.width, r.height]);
    return () => {
      stretch.stop();
      anim.cancel();
    };
  }, [resolved, region.reduced]);

  const Block = Tag as ElementType;
  const skeletonStyle: CSSProperties = resolved ? { ...style } : { width: px(width), height: px(height ?? (lines ? lines * lineHeight : 12)), ...style };
  const shape = { borderRadius: lines ? 0 : radius === "circle" ? 9999 : px(radius), "--line": `${lineHeight}px` } as CSSProperties;

  return (
    <Block ref={block} className={className ? `${styles.block} ${className}` : styles.block} data-state={resolved ? "content" : "skeleton"} style={skeletonStyle}>
      {resolved ? (
        <div className={styles.content} style={CONTENT_STYLE}>
          {children}
        </div>
      ) : null}
      <span ref={placeholder} className={styles.placeholder} aria-hidden="true" data-lines={lines || undefined} style={shape}>
        {lines ? Array.from({ length: lines }, (_, i) => <span key={i} className={styles.line} data-last={lines > 1 && i === lines - 1 ? "true" : undefined} />) : null}
      </span>
    </Block>
  );
}

const CONTENT_STYLE: CSSProperties = { opacity: 1, filter: "blur(0px)" };
