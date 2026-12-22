import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Spring, Ticker } from "../lib/spring";
import { CircleXIcon, CornerDownRightIcon, CornerUpLeftIcon, RotateCwIcon, toolMark } from "./marks";
import { MORPH } from "./motion";
import { KIND_LABEL, formatTime, formatTokens, type Bar, type Link, type Model } from "./model";
import styles from "./agent-timeline.module.css";

interface SpanCardProps {
  model: Model;
  /** The span to describe, or null to hide the card. */
  bar: Bar | null;
  axis: number;
  /** Changes when the plot scrolls or resizes, so the card re-anchors. */
  layoutKey: number;
  reduced: boolean;
  rootRef: RefObject<HTMLElement | null>;
  plotRef: RefObject<HTMLDivElement | null>;
}

const GAP = 8;
const INSET = 8;
const LEAD = 12;

function handoffNote(model: Model, bar: Bar) {
  if (!bar.links.length) return null;
  if (bar.links.length > 1) return { to: false, text: `${bar.links.length} handoffs during this span` };
  const l: Link = bar.links[0];
  const to = l.source === bar;
  const other = model.rows[to ? l.to : l.from].name.toLowerCase();
  return { to, text: `${to ? "To" : "From"} ${other}${l.label ? `: ${l.label}` : ""}` };
}

function CardBody({ model, bar }: { model: Model; bar: Bar }) {
  const row = model.rows[bar.row];
  const duration = (bar.end ?? bar.start) - bar.start;
  const note = handoffNote(model, bar);
  const mark = bar.toolName ? (bar.toolMark ?? toolMark(bar.toolName)) : null;
  return (
    <div className={styles.cardBody}>
      <p className={styles.cardHead} style={{ "--c": row.color } as CSSProperties}>
        <span className={styles.dot} />
        <span className={styles.cardAgent}>{row.name}</span>
        {row.model || row.role ? <span className={styles.cardModel}>{row.model ?? row.role}</span> : null}
      </p>
      <p className={styles.cardLabel}>{bar.label}</p>
      <p className={styles.cardMeta}>
        {bar.toolName ? (
          <span className={styles.cardTool}>
            {mark ? <span className={styles.mark}>{mark}</span> : null}
            {bar.toolName}
          </span>
        ) : (
          <span>{KIND_LABEL[bar.kind]}</span>
        )}
        <span className={styles.sep}>·</span>
        <span className={styles.tabular}>{formatTime(duration)}</span>
        {bar.tokens ? (
          <>
            <span className={styles.sep}>·</span>
            <span className={styles.tabular}>{formatTokens(bar.tokens)} tokens</span>
          </>
        ) : null}
      </p>
      {bar.failed ? (
        <p className={styles.cardFailed}>
          <CircleXIcon />
          <span>Failed{bar.detail ? `: ${bar.detail}` : ""}</span>
        </p>
      ) : bar.detail ? (
        <p className={styles.cardNote}>
          {bar.retry ? <RotateCwIcon /> : null}
          <span>{bar.detail}</span>
        </p>
      ) : null}
      {note ? (
        <p className={styles.cardNote}>
          {note.to ? <CornerUpLeftIcon /> : <CornerDownRightIcon />}
          <span>{note.text}</span>
        </p>
      ) : null}
    </div>
  );
}

/**
 * The card for the hovered, focused or pinned span. It sits above the span, or below when there is no room above,
 * glides between spans on the morph spring, springs to its new height and fades its content across.
 * It repeats the span's accessible name, so it is hidden from assistive technology.
 */
export function SpanCard({ model, bar, axis, layoutKey, reduced, rootRef, plotRef }: SpanCardProps) {
  const [shown, setShown] = useState<Bar | null>(bar);
  if (bar && bar !== shown) setShown(bar);
  const open = !!bar;
  const layer = useRef<HTMLDivElement>(null);
  const flip = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  const motion = useRef<{ x: Spring; y: Spring; h: Spring; ticker: Ticker } | null>(null);

  if (!motion.current) {
    const x = new Spring(0, { omega: MORPH, eps: 0.1 });
    const y = new Spring(0, { omega: MORPH, eps: 0.1 });
    const h = new Spring(0, { omega: MORPH, eps: 0.1 });
    const ticker = new Ticker((dt) => {
      x.step(dt);
      y.step(dt);
      h.step(dt);
      draw();
      return !(x.resting && y.resting && h.resting);
    });
    motion.current = { x, y, h, ticker };
  }

  const draw = () => {
    const m = motion.current!;
    if (layer.current) layer.current.style.transform = `translateX(${m.x.x}px) translateY(${m.y.x}px)`;
    if (card.current) card.current.style.height = `${m.h.x}px`;
  };

  // Anchor to the span: above it when the card fits inside the component, else below; clamped inside the edges.
  useLayoutEffect(() => {
    const m = motion.current!;
    const root = rootRef.current;
    const plot = plotRef.current;
    const span = shown && root?.querySelector<HTMLElement>(`[data-span-id="${CSS.escape(shown.id)}"]`);
    if (!open || !shown || !root || !plot || !span || !content.current || !layer.current) {
      wasOpen.current = false;
      return;
    }
    const r = root.getBoundingClientRect();
    const p = plot.getBoundingClientRect();
    const s = span.getBoundingClientRect();
    const width = layer.current.offsetWidth;
    const height = content.current.getBoundingClientRect().height;
    const above = s.top - r.top - GAP - height >= 0;
    const x = Math.max(INSET, Math.min(p.left - r.left + (shown.start / axis) * p.width - LEAD, r.width - width - INSET));
    const y = above ? s.top - r.top - GAP : s.bottom - r.top + GAP;
    if (flip.current) flip.current.style.transform = above ? "translateY(-100%)" : "none";
    m.x.target = x;
    m.y.target = y;
    m.h.target = height;
    if (!wasOpen.current || reduced) {
      m.x.snap();
      m.y.snap();
      m.h.snap();
      m.ticker.stop();
      draw();
    } else {
      m.ticker.kick();
    }
    wasOpen.current = true;
  }, [open, shown, axis, layoutKey, reduced, rootRef, plotRef]);

  // Content can change height after fonts load or the card narrows.
  useLayoutEffect(() => {
    const el = content.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const m = motion.current!;
      if (!wasOpen.current) return;
      m.h.target = el.getBoundingClientRect().height;
      if (reduced) {
        m.h.snap();
        draw();
      } else m.ticker.kick();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [reduced]);

  useLayoutEffect(() => () => motion.current?.ticker.stop(), []);

  // Unmount once the fade out has finished.
  useEffect(() => {
    if (open) return;
    const id = setTimeout(() => setShown(null), reduced ? 0 : 120);
    return () => clearTimeout(id);
  }, [open, reduced]);

  if (!shown) return null;
  return (
    <div ref={layer} className={styles.cardLayer} data-open={open || undefined} aria-hidden="true">
      <div ref={flip}>
        <div ref={card} className={styles.card}>
          <div ref={content}>
            <CardBody key={shown.id} model={model} bar={shown} />
          </div>
        </div>
      </div>
    </div>
  );
}

