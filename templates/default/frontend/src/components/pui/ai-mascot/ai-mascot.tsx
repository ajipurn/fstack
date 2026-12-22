"use client";

import "../lib/pui-foundation.css";
import { MascotLight } from "../lib/mascot-light";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useReducedMotion } from "../lib/use-reduced-motion";
import { MascotEngine } from "./ai-mascot-engine";
import { DRAWINGS, LINE_DASH, PEBBLE, SQUINT, STAR, stillFrame, type Drawing, type Frame, type MascotStatus } from "./ai-mascot-model";
import styles from "./ai-mascot.module.css";

export type { MascotStatus };
export type MascotTone = "accent" | "ink" | "soft";

export interface AiMascotProps {
  /** What the assistant is doing. Leave unset to play through every state on a loop. */
  status?: MascotStatus;
  /** Width and height in px. Below 56 a compact drawing takes over. */
  size?: number;
  tone?: MascotTone;
  /** Any CSS color for the body. Overrides tone; the eyes become a dark mix of it unless eyeColor is set. */
  color?: string;
  /** Any CSS color for the eyes and brows. */
  eyeColor?: string;
  /** Eyes follow the pointer over the mascot (true), anywhere on the page ("page") or never. */
  followPointer?: boolean | "page";
  /** The companion dot that floats, pulses, orbits, writes and becomes the done sparkle. */
  companion?: boolean;
  /** The contact shadow and the writing line, drawn at 56px and up. */
  ground?: boolean;
  /** Freeze on the current frame. */
  paused?: boolean;
  name?: string;
  /** Overrides the whole accessible label. */
  label?: string;
  /** Announce status changes in a polite live region. */
  announce?: boolean;
  /** Called when the self-playing loop (status unset) moves to the next state. */
  onStatusChange?: (status: MascotStatus) => void;
  className?: string;
  style?: CSSProperties;
}

/** The self-playing loop: about 20 seconds through every state, with a second, shorter idle and think. */
const SEQUENCE: readonly (readonly [MascotStatus, number])[] = [
  ["idle", 4000],
  ["listening", 2300],
  ["thinking", 2600],
  ["writing", 3500],
  ["done", 2300],
  ["idle", 1800],
  ["thinking", 1700],
  ["error", 2000],
];

const SPOKEN: Record<MascotStatus, string> = {
  idle: "ready",
  listening: "listening",
  thinking: "thinking",
  writing: "writing",
  done: "done",
  error: "something went wrong",
};

/** After Play, the state on screen holds this long before the loop moves on. */
const RESUME_HOLD = 1200;
const COMPACT_BELOW = 56;

interface Parts {
  group: SVGGElement | null;
  ground: SVGEllipseElement | null;
  line: SVGLineElement | null;
  back: SVGCircleElement | null;
  front: SVGCircleElement | null;
  glint: SVGCircleElement | null;
  eyes: SVGGElement[];
  squints: SVGGElement[];
  brows: SVGGElement | null;
  stars: SVGPathElement[];
}

const attrs = (el: Element | null | undefined, values: Record<string, string>) => {
  if (el) for (const k in values) el.setAttribute(k, values[k]);
};

function paint(parts: Parts, f: Frame) {
  attrs(parts.group, { transform: f.group });
  attrs(parts.ground, { transform: f.ground });
  attrs(parts.line, { x2: f.lineX, opacity: f.lineOpacity });
  attrs(parts.back, { ...f.dot, opacity: f.back });
  attrs(parts.front, { ...f.dot, opacity: f.front });
  attrs(parts.glint, { ...f.dot, opacity: f.glint });
  parts.eyes.forEach((el, i) => attrs(el, { transform: f.eyes[i] }));
  parts.squints.forEach((el, i) => attrs(el, f.squints[i]));
  attrs(parts.brows, f.brows);
  parts.stars.forEach((el, i) => f.stars[i] && attrs(el, f.stars[i]));
}

/** Plays SEQUENCE while `status` is unset, resuming from whatever status is on screen. */
function useSelfPlay(status: MascotStatus | undefined, paused: boolean, onStatusChange?: (s: MascotStatus) => void) {
  const [auto, setAuto] = useState<MascotStatus>(status ?? SEQUENCE[0][0]);
  if (status !== undefined && status !== auto) setAuto(status);
  const shown = status ?? auto;
  const index = useRef(0);
  const since = useRef(0);
  const controlled = useRef(status !== undefined);
  const notify = useRef(onStatusChange);
  notify.current = onStatusChange;

  useLayoutEffect(() => {
    since.current = performance.now();
  }, [shown]);

  useEffect(() => {
    if (status !== undefined) {
      controlled.current = true;
      return;
    }
    if (controlled.current) {
      controlled.current = false;
      index.current = Math.max(0, SEQUENCE.findIndex(([s]) => s === auto));
      since.current = performance.now() - (SEQUENCE[index.current][1] - RESUME_HOLD);
    }
    if (paused) return;
    const wait = Math.max(0, SEQUENCE[index.current][1] - (performance.now() - since.current));
    const timer = setTimeout(() => {
      index.current = (index.current + 1) % SEQUENCE.length;
      const next = SEQUENCE[index.current][0];
      setAuto(next);
      notify.current?.(next);
    }, wait);
    return () => clearTimeout(timer);
  }, [status, auto, paused]);

  return shown;
}

/** Feeds the pointer to the engine in drawing units, relative to the body centre. Touch is ignored. */
function usePointer(
  follow: boolean | "page",
  root: React.RefObject<HTMLSpanElement | null>,
  svg: React.RefObject<SVGSVGElement | null>,
  engine: MascotEngine,
  drawing: Drawing,
) {
  useEffect(() => {
    engine.hovering = false;
    const el = root.current;
    if (!follow || !el) return;
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === "touch" || !svg.current) return;
      const r = svg.current.getBoundingClientRect();
      const [vx, vy, vw, vh] = drawing.viewBox;
      engine.pointer = { u: vx + ((e.clientX - r.left) / r.width) * vw - 60, v: vy + ((e.clientY - r.top) / r.height) * vh - 62 };
      engine.hovering = true;
    };
    const onLeave = () => void (engine.hovering = false);
    const target: HTMLElement | Window = follow === "page" ? window : el;
    const edge = follow === "page" ? document.documentElement : el;
    target.addEventListener("pointermove", onMove as EventListener);
    edge.addEventListener("pointerleave", onLeave);
    return () => {
      target.removeEventListener("pointermove", onMove as EventListener);
      edge.removeEventListener("pointerleave", onLeave);
      engine.hovering = false;
    };
  }, [follow, root, svg, engine, drawing]);
}

/**
 * A small assistant character drawn in SVG: a soft pebble with pill eyes, a form shade and a companion dot.
 * One requestAnimationFrame loop writes SVG attributes through refs; React renders once per status. The
 * loop stops off screen and in hidden tabs, and its clock only runs while it does, so it resumes on the
 * same frame.
 */
export function AiMascot({
  status,
  size = 96,
  tone = "accent",
  color,
  eyeColor,
  followPointer = true,
  companion = true,
  ground = true,
  paused = false,
  name = "Assistant",
  label,
  announce = false,
  onStatusChange,
  className,
  style,
}: AiMascotProps) {
  const shown = useSelfPlay(status, paused, onStatusChange);
  const reduced = useReducedMotion();
  const drawing = DRAWINGS[size < COMPACT_BELOW ? "compact" : "full"];
  const showGround = ground && !drawing.compact;
  const clipId = `mascot-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const text = label ?? `${name}, ${SPOKEN[shown]}`;

  const root = useRef<HTMLSpanElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const parts = useRef<Parts>({ group: null, ground: null, line: null, back: null, front: null, glint: null, eyes: [], squints: [], brows: null, stars: [] });
  const [engine] = useState(() => new MascotEngine(shown, drawing));
  // The first render carries the still pose, so the drawing is right before any script runs. Later renders
  // keep these attributes untouched; the loop owns them.
  const first = useRef<{ drawing: Drawing; frame: Frame } | null>(null);
  if (first.current?.drawing !== drawing) first.current = { drawing, frame: stillFrame(shown, drawing) };
  const initial = first.current.frame;

  useLayoutEffect(() => {
    engine.setStatus(shown);
    if (reduced) paint(parts.current, stillFrame(shown, drawing));
  }, [engine, shown, reduced, drawing]);

  usePointer(reduced ? false : followPointer, root, svg, engine, drawing);

  useEffect(() => {
    if (reduced || paused) return;
    const el = root.current;
    let raf = 0;
    let last = 0;
    let onScreen = true;
    const tick = (now: number) => {
      const dt = last ? (now - last) / 1000 : 0;
      last = now;
      paint(parts.current, engine.frame(dt, drawing));
      raf = requestAnimationFrame(tick);
    };
    const sync = () => {
      const run = onScreen && document.visibilityState === "visible";
      if (run && !raf) {
        last = 0;
        raf = requestAnimationFrame(tick);
      } else if (!run && raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    };
    const io = new IntersectionObserver((entries) => {
      onScreen = entries[entries.length - 1].isIntersecting;
      sync();
    });
    if (el) io.observe(el);
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      cancelAnimationFrame(raf);
      io.disconnect();
      document.removeEventListener("visibilitychange", sync);
    };
  }, [engine, reduced, paused, drawing]);

  const vars: Record<string, string> = {};
  if (color) {
    vars["--mascot-body"] = color;
    vars["--mascot-dot"] = color;
    vars["--mascot-eye"] = `color-mix(in oklab, ${color} 30%, black)`;
  }
  if (eyeColor) vars["--mascot-eye"] = eyeColor;

  const set = <K extends keyof Parts>(key: K) => (el: Parts[K]) => void (parts.current[key] = el);
  const setAt = (key: "eyes" | "squints" | "stars", i: number) => (el: SVGGElement | SVGPathElement | null) => {
    if (el) (parts.current[key] as Element[])[i] = el;
  };
  const dot = initial.dot;

  return (
    <span
      ref={root}
      className={className ? `${styles.root} ${className}` : styles.root}
      data-tone={tone}
      data-status={shown}
      style={{ width: size, height: size, ...vars, ...style }}
    >
      <svg ref={svg} className={styles.svg} viewBox={drawing.viewBox.join(" ")} width={size} height={size} role="img" aria-label={text} focusable="false">
        <defs>
          <MascotLight id={clipId + "-light"} />
          <clipPath id={clipId}>
            <path d={PEBBLE} />
          </clipPath>
        </defs>
        {showGround && (
          <>
            <ellipse ref={set("ground")} className={styles.ground} cx="0" cy="0" rx="29" ry="3.2" transform={initial.ground} />
            <line
              ref={set("line")}
              className={styles.line}
              x1={drawing.pen.x0}
              y1={drawing.pen.y}
              x2={initial.lineX}
              y2={drawing.pen.y}
              strokeWidth="2.6"
              strokeDasharray={LINE_DASH}
              opacity={initial.lineOpacity}
            />
          </>
        )}
        {companion && <circle ref={set("back")} className={styles.dot} cx={dot.cx} cy={dot.cy} r={dot.r} opacity={initial.back} />}
        <g ref={set("group")} transform={initial.group}>
          <g clipPath={`url(#${clipId})`}>
            <path className={styles.shade} d={PEBBLE} />
            <path fill={`url(#${clipId}-light)`} d={PEBBLE} transform="translate(-2.5 -4)" />
          </g>
          {tone === "soft" && !color && <path className={styles.outline} d={PEBBLE} />}
          <g className={styles.eyes}>
            {initial.eyes.map((t, i) => (
              <g key={`e${i}`} ref={setAt("eyes", i)} transform={t}>
                <line x1="0" y1={-drawing.eyeHalf} x2="0" y2={drawing.eyeHalf} strokeWidth={drawing.eyeWidth} />
              </g>
            ))}
            {initial.squints.map((s, i) => (
              <g key={`s${i}`} ref={setAt("squints", i)} transform={s.transform} opacity={s.opacity}>
                <path d={SQUINT} strokeWidth={drawing.squintWidth} fill="none" />
              </g>
            ))}
            <g ref={set("brows")} transform={initial.brows.transform} opacity={initial.brows.opacity}>
              <line x1="40.5" y1="46.5" x2="52" y2="43" strokeWidth={drawing.browWidth} />
              <line x1="68" y1="43" x2="79.5" y2="46.5" strokeWidth={drawing.browWidth} />
            </g>
          </g>
        </g>
        {companion && (
          <>
            <g opacity="1">
              <circle ref={set("front")} className={styles.dot} cx={dot.cx} cy={dot.cy} r={dot.r} opacity={initial.front} />
              <circle ref={set("glint")} className={styles.glint} cx={dot.cx} cy={dot.cy} r={dot.r} opacity={initial.glint} />
            </g>
            {initial.stars.map((s, i) => (
              <path key={`p${i}`} ref={setAt("stars", i)} className={styles.dot} d={STAR} transform={s.transform} opacity={s.opacity} />
            ))}
          </>
        )}
      </svg>
      {announce && (
        <span className={styles.srOnly} aria-live="polite">
          {text}
        </span>
      )}
    </span>
  );
}
