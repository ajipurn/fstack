import { useCallback, useLayoutEffect, useRef, useState, type HTMLAttributes, type ReactNode, type Ref, type RefObject } from "react";
import { Spring, Ticker, type SpringOptions } from "./spring";
import { useReducedMotion } from "./use-reduced-motion";

/**
 * Crossfades: content that changes identity plays out while its replacement plays in. Two techniques share this
 * module. `useCrossfade` and `<Swap>` keep the outgoing content mounted as a React layer; `useGhostSwap` and
 * `<TextSwap>` lift the node React just removed back in as an inert ghost, for content whose markup must stay as it is.
 */

export type CrossfadePhase = "rest" | "enter" | "exit";

export interface CrossfadeLayer<T> {
  /** Unique per entrance: use it as the React key, so a leaving layer keeps its element. */
  id: number;
  key: string;
  value: T;
  phase: CrossfadePhase;
}

const isEmpty = (value: unknown) => value == null || value === false;

/**
 * Remembers what showed under the previous key so it can play out while the new one plays in. `layers` lists the
 * leaving layers, oldest first, then the current one. A new key enters ("enter") while the old one leaves ("exit"),
 * keeping the value it showed; the same key with a new value updates in place; nothing animates on mount ("rest").
 * A value that is null, undefined or false leaves nothing to play out. Reduced motion swaps at once. Call `drop`
 * when a leaving layer has played out.
 */
export function useCrossfade<T>(key: string, value: T, reduced: boolean) {
  const [state, setState] = useState(() => ({ next: 1, layers: [{ id: 0, key, value, phase: "rest" as CrossfadePhase }] }));
  const shown = useRef(value);
  let { layers } = state;
  const current = layers[layers.length - 1];
  if (current.key !== key) {
    const stay = reduced ? [] : layers.slice(0, -1).filter((l) => l.key !== key);
    const leave = reduced || isEmpty(shown.current) ? [] : [{ ...current, value: shown.current, phase: "exit" as const }];
    const next = { next: state.next + 1, layers: [...stay, ...leave, { id: state.next, key, value, phase: (reduced ? "rest" : "enter") as CrossfadePhase }] };
    setState(next);
    layers = next.layers;
  }
  useLayoutEffect(() => {
    shown.current = value;
  });
  const drop = useCallback((id: number) => setState((s) => ({ ...s, layers: s.layers.filter((l, i) => l.id !== id || i === s.layers.length - 1) })), []);
  const top = layers[layers.length - 1];
  return { layers: layers.map((l) => (l === top ? { ...l, value } : l)), drop };
}

/**
 * Resolves once no finite animation still plays on `el` or inside it (at once when none does). An animation that is
 * cancelled on the way, such as an entrance the exit replaces, counts as done; one that starts meanwhile is waited for.
 */
async function settled(el: Element) {
  for (;;) {
    const playing = el
      .getAnimations({ subtree: true })
      .filter((a) => (a.playState === "running" || a.playState === "paused") && a.effect?.getComputedTiming().endTime !== Infinity);
    if (!playing.length) return;
    await Promise.allSettled(playing.map((a) => a.finished));
  }
}

interface SwapLayerValue {
  node: ReactNode;
  className?: string;
  props?: HTMLAttributes<HTMLElement>;
}

export interface SwapProps extends Omit<HTMLAttributes<HTMLElement>, "children"> {
  /** Changing the key swaps the content: the old copy plays out while the new one plays in. */
  swapKey: string;
  children?: ReactNode;
  /** Swap at once. Defaults to the viewer's reduced-motion preference. */
  reduced?: boolean;
  /** The element for the slot and each layer. */
  as?: "span" | "div" | "p";
  /** Render the layers straight into the parent, with no slot around them. */
  bare?: boolean;
  /** On every layer; a leaving layer keeps the class and attributes it had. */
  itemClassName?: string;
  itemProps?: HTMLAttributes<HTMLElement> & Record<`data-${string}`, string | undefined>;
  /** Paint order: leaving layers before the current one (it paints on top), or after it. */
  order?: "exit-first" | "enter-first";
  /** Plays the entrance on a new layer. CSS on `[data-phase="enter"]` works as well. */
  onEnter?: (el: HTMLElement) => void;
  /** Plays the exit on a leaving layer. CSS on `[data-phase="exit"]` works as well. */
  onExit?: (el: HTMLElement) => void;
  /** Springs the slot's width from the old content's to the new content's. */
  width?: SpringOptions;
  ref?: Ref<HTMLElement>;
}

/**
 * Crossfades content when `swapKey` changes. Layers carry `data-phase="enter"` or `"exit"` for the entry's CSS; a
 * leaving layer is `aria-hidden` and inert, and unmounts once its animations (CSS or `onExit`'s) have finished.
 */
export function Swap({
  swapKey,
  children,
  reduced: reducedProp,
  as: Tag = "span",
  bare,
  itemClassName,
  itemProps,
  order = "exit-first",
  onEnter,
  onExit,
  width,
  ref,
  ...slotProps
}: SwapProps) {
  const prefersReduced = useReducedMotion();
  const reduced = reducedProp ?? prefersReduced;
  const { layers, drop } = useCrossfade<SwapLayerValue>(swapKey, { node: children, className: itemClassName, props: itemProps }, reduced);
  const els = useRef(new Map<number, HTMLElement>());
  const started = useRef(new Map<number, CrossfadePhase>());
  const slot = useRef<HTMLElement | null>(null);
  const motion = useRef({ onEnter, onExit });
  motion.current = { onEnter, onExit };

  useLayoutEffect(() => {
    for (const layer of layers) {
      const el = els.current.get(layer.id);
      if (!el || started.current.get(layer.id) === layer.phase) continue;
      started.current.set(layer.id, layer.phase);
      if (layer.phase === "enter") motion.current.onEnter?.(el);
      if (layer.phase === "exit") {
        motion.current.onExit?.(el);
        void settled(el).then(() => {
          if (started.current.get(layer.id) !== "exit") return;
          started.current.delete(layer.id);
          drop(layer.id);
        });
      }
    }
    for (const id of started.current.keys()) if (!layers.some((l) => l.id === id)) started.current.delete(id);
  });

  useWidthMorph(width ? slot : null, layers[layers.length - 1].id, reduced, width);

  const shownLayers = order === "exit-first" ? layers : [layers[layers.length - 1], ...layers.slice(0, -1)];
  const rendered = shownLayers.map((layer) =>
    isEmpty(layer.value.node) ? null : (
      <Tag
        key={layer.id}
        ref={(el: HTMLElement | null) => void (el ? els.current.set(layer.id, el) : els.current.delete(layer.id))}
        className={layer.value.className}
        {...layer.value.props}
        data-phase={layer.phase === "rest" ? undefined : layer.phase}
        aria-hidden={layer.phase === "exit" || undefined}
        inert={layer.phase === "exit" || undefined}
      >
        {layer.value.node}
      </Tag>
    ),
  );
  if (bare) return <>{rendered}</>;
  return (
    <Tag
      ref={(el: HTMLElement | null) => {
        slot.current = el;
        if (typeof ref === "function") ref(el);
        else if (ref) ref.current = el;
      }}
      {...slotProps}
    >
      {rendered}
    </Tag>
  );
}

/**
 * Lets a slot's width follow its content on a spring whenever `id` changes: from the width it has (mid-flight
 * included) to the width of the new content alone, leaving layers left out of the measure. At rest the slot sizes
 * itself again.
 */
function useWidthMorph(slot: RefObject<HTMLElement | null> | null, id: number, reduced: boolean, options: SpringOptions | undefined) {
  const state = useRef<{ id: number; width: number; el?: HTMLElement; observer?: ResizeObserver; spring?: Spring; ticker?: Ticker }>({ id, width: 0 });
  useLayoutEffect(() => {
    const el = slot?.current;
    const s = state.current;
    if (!el || !options) return;
    if (s.el !== el) {
      s.el = el;
      s.width = el.getBoundingClientRect().width;
      // Observed, not measured on every render: a streaming parent renders many times a second.
      s.observer?.disconnect();
      s.observer = new ResizeObserver(([entry]) => {
        if (!s.ticker?.running) s.width = entry.borderBoxSize[0].inlineSize;
      });
      s.observer.observe(el);
    }
    if (!s.spring) {
      const spring = new Spring(0, options);
      s.spring = spring;
      s.ticker = new Ticker((dt) => {
        spring.step(dt);
        s.width = spring.x;
        if (s.el) s.el.style.width = spring.resting ? "" : `${spring.x}px`;
        return !spring.resting;
      });
    }
    const { spring, ticker } = s as Required<typeof s>;
    if (s.id === id) return;
    s.id = id;
    const from = s.width;
    el.style.width = "";
    const leaving = [...el.children].filter((c): c is HTMLElement => c instanceof HTMLElement && c.dataset.phase === "exit");
    for (const l of leaving) l.style.display = "none";
    const to = el.getBoundingClientRect().width;
    for (const l of leaving) l.style.display = "";
    if (reduced || !from || Math.abs(to - from) < 0.5) {
      ticker.stop();
      s.width = to;
      return;
    }
    if (!ticker.running) spring.snap(from);
    spring.target = to;
    el.style.width = `${spring.x}px`;
    ticker.kick();
  });
  useLayoutEffect(
    () => () => {
      const s = state.current;
      s.ticker?.stop();
      s.observer?.disconnect();
      s.el = undefined;
    },
    [],
  );
}

export interface GhostSwapMotion {
  /** Plays the entrance on the new node. */
  enter?: (el: HTMLElement) => void;
  /** Plays the exit on the ghost and resolves when it is done; the ghost is removed then. */
  exit: (ghost: HTMLElement) => Promise<unknown>;
  /** Added to the ghost, which is pinned where the old node stood (left, top and width inline). */
  ghostClassName?: string;
}

/**
 * Cross-fades a holder's content whenever `swapKey` changes, without changing its markup. The live child is marked
 * `data-swap`; the node React just removed comes back as an inert ghost at the spot it left and plays `exit`, while
 * the new one plays `enter`. Nothing waits on the exit, so the new layout settles at once.
 */
export function useGhostSwap(holder: RefObject<HTMLElement | null>, swapKey: string, reduced: boolean, motion: GhostSwapMotion) {
  const latest = useRef(motion);
  latest.current = motion;
  const last = useRef<{ key: string; node: HTMLElement | null; box: { left: number; top: number; width: number } }>({
    key: swapKey,
    node: null,
    box: { left: 0, top: 0, width: 0 },
  });
  useLayoutEffect(() => {
    const h = holder.current;
    if (!h) return;
    const node = h.querySelector<HTMLElement>(":scope > [data-swap]");
    const prev = last.current;
    const hb = h.getBoundingClientRect();
    const nb = node?.getBoundingClientRect();
    last.current = { key: swapKey, node, box: nb ? { left: nb.left - hb.left, top: nb.top - hb.top, width: nb.width } : prev.box };
    if (prev.key === swapKey || reduced || !prev.node || !node || prev.node === node) return;
    const { enter, exit, ghostClassName } = latest.current;
    const ghost = prev.node;
    ghost.removeAttribute("data-swap");
    ghost.setAttribute("aria-hidden", "true");
    ghost.inert = true;
    if (ghostClassName) ghost.classList.add(ghostClassName);
    Object.assign(ghost.style, { left: `${prev.box.left}px`, top: `${prev.box.top}px`, width: `${prev.box.width}px` });
    h.appendChild(ghost);
    const remove = () => ghost.remove();
    exit(ghost).then(remove, remove);
    enter?.(node);
  }, [swapKey, reduced, holder]);
}

export interface TextSwapProps extends GhostSwapMotion {
  text: string;
  reduced: boolean;
  /** The holder: it should be `position: relative`, as the ghost is placed absolutely inside it. */
  className?: string;
  /** The text's own element. */
  textClassName?: string;
  "aria-hidden"?: boolean;
}

/** Text that swaps through `useGhostSwap` whenever it changes. */
export function TextSwap({ text, reduced, className, textClassName, enter, exit, ghostClassName, "aria-hidden": ariaHidden }: TextSwapProps) {
  const holder = useRef<HTMLSpanElement>(null);
  useGhostSwap(holder, text, reduced, { enter, exit, ghostClassName });
  return (
    <span ref={holder} className={className} aria-hidden={ariaHidden}>
      <span key={text} data-swap="" className={textClassName}>
        {text}
      </span>
    </span>
  );
}
