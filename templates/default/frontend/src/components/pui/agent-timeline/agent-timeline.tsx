"use client";

import "../lib/pui-foundation.css";
import {
  Fragment,
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { IconButton } from "../button/button";
import { TextShimmer } from "../lib/text-shimmer";
import { prefersReducedMotion, useReducedMotion } from "../lib/use-reduced-motion";
import { SegmentedControl } from "../segmented-control/segmented-control";
import { CircleCheckIcon, CircleXIcon, CornerDownRightIcon, modelMark, PauseIcon, PlayIcon, RotateCcwIcon, RotateCwIcon } from "./marks";
import {
  barEnd,
  formatCost,
  formatTick,
  formatTime,
  formatTokens,
  normalize,
  spanName,
  tickStep,
  totals,
  tracePath,
  working,
  type AgentTimelineRun,
  type AgentTimelineSpan,
  type Bar,
  type Link,
  type Model,
} from "./model";
import { Replay, type ClockState } from "./replay";
import { SpanCard } from "./span-card";
import styles from "./agent-timeline.module.css";

export type { AgentTimelineAgent, AgentTimelineHandoff, AgentTimelineRun, AgentTimelineSpan, AgentTimelineTool, SpanKind } from "./model";

export interface AgentTimelineProps {
  /** The recorded run, or a run in progress with `live`. */
  run: AgentTimelineRun;
  /** Replay the run from the start on mount, unless reduced motion is on. Otherwise it rests on the finished run. */
  autoPlay?: boolean;
  /** Playback speed, controlled. */
  speed?: number;
  defaultSpeed?: number;
  onSpeedChange?: (speed: number) => void;
  /** The speeds the speed control offers. One or none hides the control. */
  speeds?: number[];
  live?: boolean;
  onSpanSelect?: (span: AgentTimelineSpan | null) => void;
  onComplete?: () => void;
  className?: string;
  style?: CSSProperties;
}

const ROW = 44;
const BAR = 16;
const PAD = 6;
const AXIS_H = 30;
const STEP = 0.5;
const BIG_STEP = 5;
/** How long the replay leaves the scroll position alone after the person scrolls. */
const SCROLL_HOLD = 1500;
const EPS = 1e-6;

const barTop = (row: number) => PAD + row * ROW + (ROW - BAR) / 2;
const barCenter = (row: number) => PAD + row * ROW + ROW / 2;

/** The axis of a live run grows in calm 10 second steps ahead of the clock. */
const liveAxis = (end: number, t: number) => Math.max(10, Math.ceil((Math.max(end, t) + 2) / 10) * 10);

function linkStyle(model: Model, l: Link): CSSProperties {
  const upper = Math.min(l.from, l.to);
  const lower = Math.max(l.from, l.to);
  const top = barTop(upper) + BAR;
  return {
    "--c": model.rows[lower].color,
    top: `${top}px`,
    height: `${barCenter(lower) - top + 0.75}px`,
    left: `calc(${l.x0} / var(--axis) * 100% - ${l.shape === "out" ? 0.75 : 0}px)`,
    width: `calc(${l.x1 - l.x0} / var(--axis) * 100% + 0.75px)`,
  } as CSSProperties;
}

function portStyle(model: Model, l: Link): CSSProperties {
  const upper = Math.min(l.from, l.to);
  return {
    "--c": model.rows[Math.max(l.from, l.to)].color,
    top: `${barTop(upper) + BAR}px`,
    left: `calc(${l.at} / var(--axis) * 100%)`,
    "--delay": l.shape === "in" ? "260ms" : "0ms",
  } as CSSProperties;
}

/** "5 agents · 26.4s · 1.5x faster than sequential · $0.16": the speedup counts only real work. */
function finishedSummary(model: Model, duration: number) {
  const speedup = duration > 0 ? model.work / duration : 0;
  return [
    `${model.rows.length} agents`,
    formatTime(duration),
    speedup >= 1.05 ? `${speedup.toFixed(1)}x faster than sequential` : null,
    formatCost(totals(model, duration).cost),
  ].filter((p): p is string => p !== null);
}

/** Distance from a time to a span: zero inside it. */
const gap = (b: Bar, t: number, now: number) => (t < b.start ? b.start - t : t > barEnd(b, now) ? t - barEnd(b, now) : 0);

interface SpanApi {
  register: (id: string, el: HTMLButtonElement | null) => void;
  key: (bar: Bar, e: ReactKeyboardEvent<HTMLButtonElement>) => void;
  pin: (bar: Bar) => void;
  hover: (id: string, on: boolean) => void;
  focus: (bar: Bar, el: HTMLButtonElement) => void;
  blur: (id: string) => void;
}

interface SpanButtonProps {
  bar: Bar;
  name: string;
  state: "active" | "done";
  failed: boolean;
  pressed: boolean;
  dim: boolean;
  tabStop: boolean;
  api: { current: SpanApi };
}

/** One span. Memoized: it only re-renders when its own state changes, never per frame. */
const SpanButton = memo(function SpanButton({ bar, name, state, failed, pressed, dim, tabStop, api }: SpanButtonProps) {
  const d = bar.end === null ? 99999 : bar.end - bar.start;
  return (
    <button
      ref={(el) => api.current.register(bar.id, el)}
      type="button"
      className={styles.span}
      data-kind={bar.kind}
      data-state={state}
      data-span-id={bar.id}
      data-failed={failed || undefined}
      data-dim={dim || undefined}
      aria-pressed={pressed}
      aria-label={name}
      tabIndex={tabStop ? 0 : -1}
      style={{ "--s": bar.start, "--d": d } as CSSProperties}
      onClick={() => api.current.pin(bar)}
      onKeyDown={(e) => api.current.key(bar, e)}
      onPointerEnter={(e) => e.pointerType === "mouse" && api.current.hover(bar.id, true)}
      onPointerLeave={(e) => e.pointerType === "mouse" && api.current.hover(bar.id, false)}
      onFocus={(e) => api.current.focus(bar, e.currentTarget)}
      onBlur={() => api.current.blur(bar.id)}
    >
      {failed ? <CircleXIcon className={styles.spanIcon} strokeWidth={2} /> : bar.retry && state === "done" ? <RotateCwIcon className={styles.spanIcon} strokeWidth={2} /> : null}
    </button>
  );
});

const Sep = () => (
  <span className={styles.sep} aria-hidden="true">
    {" ·"}
  </span>
);

/** A counter that reserves the width of its final value, so the status line never shifts while it counts. */
function Count({ value, final }: { value: string; final?: string }) {
  return (
    <span className={styles.count}>
      {final !== undefined && final.length !== value.length ? (
        <span className={styles.countSizer} aria-hidden="true">
          {final}
        </span>
      ) : null}
      <span className={styles.countValue}>{value}</span>
    </span>
  );
}

/**
 * A compact timeline of one orchestrated agent run. Rows are agents on a shared time axis, connectors show
 * handoffs, and a playhead replays the run while the header counts time, tokens and cost.
 */
export function AgentTimeline({
  run,
  autoPlay = false,
  speed: speedProp,
  defaultSpeed = 1,
  onSpeedChange,
  speeds = [1, 2],
  live = false,
  onSpanSelect,
  onComplete,
  className,
  style,
}: AgentTimelineProps) {
  const uid = useId();
  const model = useMemo(() => normalize(run.agents, run.spans, run.handoffs ?? []), [run]);
  const duration = run.duration ?? model.end;
  const reduced = useReducedMotion();
  const heading = run.title ?? "Agent run";

  const rootRef = useRef<HTMLElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  const knobRef = useRef<HTMLSpanElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());

  const [clock, setClock] = useState<ClockState>(() => {
    if (live) return { t: 0, phase: "live" };
    if (autoPlay && !prefersReducedMotion()) return { t: 0, phase: "playing" };
    return { t: duration, phase: "finished" };
  });
  const [ownSpeed, setOwnSpeed] = useState(defaultSpeed);
  const speed = speedProp ?? ownSpeed;
  const [message, setMessage] = useState(() => (clock.phase === "finished" ? `Run finished: ${finishedSummary(model, duration).join(", ")}` : ""));
  const [drawn, setDrawn] = useState(clock.phase !== "finished");
  const [pinned, setPinned] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [rover, setRover] = useState<string | null>(null);
  const [layoutKey, setLayoutKey] = useState(0);
  const [scrolled, setScrolled] = useState(false);

  const axis = clock.phase === "live" ? liveAxis(model.end, clock.t) : duration;
  const now = clock.phase === "finished" ? duration : clock.t;
  const finished = clock.phase === "finished";
  const running = clock.phase === "playing" || clock.phase === "live";

  const final = useMemo(() => totals(model, duration), [model, duration]);
  const summary = finishedSummary(model, duration);

  // Callbacks the clock calls from animation frames read the latest render through this ref.
  const latest = useRef({ axis, summary, onComplete, phase: clock.phase });
  latest.current = { axis, summary, onComplete, phase: clock.phase };
  const userScrollAt = useRef(-Infinity);
  const autoScroll = useRef<number | null>(null);
  const overflows = useRef(false);

  const follow = (t: number) => {
    const sc = scrollerRef.current;
    const plot = plotRef.current;
    const labels = labelsRef.current;
    if (!sc || !plot || !labels || !overflows.current) return;
    if (performance.now() - userScrollAt.current < SCROLL_HOLD) return;
    const p = plot.getBoundingClientRect();
    const x = p.left - sc.getBoundingClientRect().left + sc.scrollLeft + (t / latest.current.axis) * p.width;
    const min = sc.scrollLeft + labels.offsetWidth + 12;
    const max = sc.scrollLeft + sc.clientWidth - 24;
    let to: number | null = null;
    if (x > max) to = x - sc.clientWidth + 24;
    else if (x < min) to = x - labels.offsetWidth - 12;
    if (to === null) return;
    sc.scrollLeft = Math.max(0, Math.min(to, sc.scrollWidth - sc.clientWidth));
    autoScroll.current = sc.scrollLeft;
  };

  const engine = useRef<Replay | null>(null);
  if (!engine.current) {
    engine.current = new Replay(
      {
        frame: (t) => {
          // Follow reads the layout, so it runs before the write below.
          if (latest.current.phase !== "paused") follow(t);
          plotRef.current?.style.setProperty("--now", t.toFixed(3));
        },
        sync: setClock,
        ended: () => {
          setMessage(`Run finished: ${latest.current.summary.join(", ")}`);
          latest.current.onComplete?.();
        },
      },
      clock,
      duration,
    );
  }
  const replay = engine.current;
  replay.speed = speed;

  useLayoutEffect(() => {
    plotRef.current?.style.setProperty("--now", replay.t.toFixed(3));
  }, [replay]);

  useEffect(() => {
    if (replay.duration === duration) return;
    replay.duration = duration;
    if (replay.phase === "finished") replay.finish();
  }, [replay, duration]);

  // The clock only runs while the timeline is in view.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const io = new IntersectionObserver(([entry]) => replay.setVisible(entry.isIntersecting));
    io.observe(root);
    return () => {
      io.disconnect();
      replay.dispose();
    };
  }, [replay]);

  // Live: follow the clock; when the run ends, settle on the summary.
  const wasLive = useRef(live);
  useEffect(() => {
    if (live) {
      replay.follow(run.startedAt ?? Date.now() - replay.t * 1000);
    } else if (wasLive.current) {
      replay.duration = duration;
      replay.finish();
      setMessage(`Run finished: ${latest.current.summary.join(", ")}`);
      latest.current.onComplete?.();
    }
    wasLive.current = live;
  }, [live, replay, run.startedAt, duration]);

  // Re-anchor the span card when the frame resizes, and note whether the plot scrolls: the clock asks on every frame.
  useEffect(() => {
    const sc = scrollerRef.current;
    const plot = plotRef.current;
    if (!sc || !plot) return;
    const ro = new ResizeObserver(() => {
      overflows.current = sc.scrollWidth > sc.clientWidth + 1;
      setLayoutKey((k) => k + 1);
    });
    ro.observe(sc);
    ro.observe(plot);
    return () => ro.disconnect();
  }, []);

  const visible = (b: Bar) => b.start <= now + EPS;
  const pinnedBar = pinned ? model.byId.get(pinned) : undefined;
  const path = useMemo(() => (pinnedBar ? tracePath(model, pinnedBar) : null), [model, pinnedBar]);
  const firstBar = model.bars.find(visible);
  const roverBar = [pinned, rover].map((id) => (id ? model.byId.get(id) : undefined)).find((b) => b && visible(b)) ?? firstBar;
  const cardId = hovered ?? focused ?? pinned;
  const cardBar = cardId ? model.byId.get(cardId) : undefined;

  const announcePause = () => setMessage(`Paused at ${formatTime(replay.t)}`);
  const announcePlay = (s = speed) => setMessage(`Replaying at ${s}x`);

  const toggle = () => {
    setDrawn(true);
    if (replay.phase === "playing") {
      replay.pause();
      announcePause();
    } else {
      replay.play();
      announcePlay();
    }
  };

  const restart = () => {
    setDrawn(true);
    replay.restart();
    announcePlay();
  };

  const changeSpeed = (s: number) => {
    if (speedProp === undefined) setOwnSpeed(s);
    onSpeedChange?.(s);
    if (replay.phase === "playing") announcePlay(s);
  };

  const seek = (t: number) => {
    replay.seek(t);
    if (replay.phase === "paused") announcePause();
  };

  const timeAt = (clientX: number) => {
    const p = plotRef.current!.getBoundingClientRect();
    return ((clientX - p.left) / p.width) * axis;
  };

  const dragging = useRef(false);
  const onAxisDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (clock.phase === "live" || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragging.current = true;
    knobRef.current?.focus({ preventScroll: true });
    seek(timeAt(e.clientX));
  };
  const onAxisMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragging.current) seek(timeAt(e.clientX));
  };
  const onAxisUp = () => {
    dragging.current = false;
  };

  const onKnobKey = (e: ReactKeyboardEvent<HTMLSpanElement>) => {
    const small = e.shiftKey ? BIG_STEP : STEP;
    const by: Record<string, number> = { ArrowLeft: -small, ArrowDown: -small, ArrowRight: small, ArrowUp: small, PageUp: BIG_STEP, PageDown: -BIG_STEP };
    let t: number | null = null;
    if (e.key in by) t = replay.t + by[e.key];
    else if (e.key === "Home") t = 0;
    else if (e.key === "End") t = axis;
    if (t === null) return;
    e.preventDefault();
    seek(t);
  };

  const pin = (bar: Bar | null) => {
    setPinned(bar?.id ?? null);
    onSpanSelect?.(bar?.source ?? null);
  };

  const api = useRef<SpanApi>(null!);
  api.current = {
    register: (id, el) => {
      if (el) buttons.current.set(id, el);
      else buttons.current.delete(id);
    },
    pin: (bar) => pin(pinned === bar.id ? null : bar),
    hover: (id, on) => setHovered((h) => (on ? id : h === id ? null : h)),
    focus: (bar, el) => {
      setRover(bar.id);
      setFocused(el.matches(":focus-visible") ? bar.id : null);
    },
    blur: (id) => setFocused((f) => (f === id ? null : f)),
    key: (bar, e) => {
      const rowBars = model.rows[bar.row].spans.filter(visible);
      const i = rowBars.indexOf(bar);
      let next: Bar | undefined;
      if (e.key === "ArrowLeft") next = rowBars[i - 1];
      else if (e.key === "ArrowRight") next = rowBars[i + 1];
      else if (e.key === "Home") next = rowBars[0];
      else if (e.key === "End") next = rowBars[rowBars.length - 1];
      else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        const dir = e.key === "ArrowUp" ? -1 : 1;
        const mid = (bar.start + barEnd(bar, now)) / 2;
        for (let r = bar.row + dir; r >= 0 && r < model.rows.length && !next; r += dir) {
          for (const c of model.rows[r].spans.filter(visible)) if (!next || gap(c, mid, now) < gap(next, mid, now)) next = c;
        }
      } else return;
      e.preventDefault();
      if (!next) return;
      setRover(next.id);
      buttons.current.get(next.id)?.focus();
    },
  };

  const onRootKey = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key === "Escape" && pinned) {
      e.preventDefault();
      pin(null);
    }
  };

  const onScroll = () => {
    const sc = scrollerRef.current!;
    if (autoScroll.current === null || Math.abs(sc.scrollLeft - autoScroll.current) > 1) userScrollAt.current = performance.now();
    autoScroll.current = null;
    setScrolled(sc.scrollLeft > 0);
    if (cardBar) setLayoutKey((k) => k + 1);
  };

  const { tokens, cost } = totals(model, now);
  const word = running ? "Running" : now <= 0 ? "Ready" : "Paused";
  const step = tickStep(axis);
  const ticks: number[] = [];
  for (let v = 0; v <= axis + EPS; v += step) ticks.push(Number(v.toFixed(3)));
  const liveLinks = model.links.filter((l) => now >= l.at - EPS);
  const hasFailed = model.bars.some((b) => b.failed);
  const animate = drawn && !reduced;

  return (
    <section
      ref={rootRef}
      className={className ? `${styles.root} ${className}` : styles.root}
      style={style}
      aria-labelledby={`${uid}-title`}
      onKeyDown={onRootKey}
    >
      <div className={styles.inner}>
        <header className={styles.header}>
          <h3 id={`${uid}-title`} className={styles.title}>
            {heading}
          </h3>
          <div className={styles.status}>
            <p className={styles.layer} data-on={!finished || undefined} aria-hidden={finished || undefined}>
              <span className={styles.word}>
                <span className={styles.wordItem} data-on={word === "Running" || undefined}>
                  <TextShimmer active={running} display="inline">Running</TextShimmer>
                </span>
                <span className={styles.wordItem} data-on={word === "Paused" || undefined}>
                  Paused
                </span>
                <span className={styles.wordItem} data-on={word === "Ready" || undefined}>
                  Ready
                </span>
              </span>
              <Sep />{" "}
              <span className={styles.part}>
                <Count value={formatTime(now)} final={finished ? undefined : formatTime(axis)} />
              </span>
              <Sep />{" "}
              <span className={styles.part}>
                <Count value={formatTokens(tokens)} final={finished ? undefined : formatTokens(final.tokens)} />{" "}
                <span className={styles.unit}>tokens</span>
              </span>
              <Sep />{" "}
              <span className={styles.part}>
                <Count value={formatCost(cost)} />
              </span>
              {running ? <span className={styles.srOnly}>, {working(model, now)} agents working</span> : null}
            </p>
            <p className={styles.layer} data-on={finished || undefined} aria-hidden={!finished || undefined}>
              <CircleCheckIcon className={styles.doneIcon} />
              <span className={styles.srOnly}>Finished: </span>
              {summary.map((part, i) => (
                <Fragment key={part}>
                  {i ? (
                    <>
                      <Sep />{" "}
                    </>
                  ) : null}
                  <span className={styles.part}>{part}</span>
                </Fragment>
              ))}
            </p>
          </div>
        </header>

        <div ref={scrollerRef} className={styles.scroller} data-scrolled={scrolled || undefined} onScroll={onScroll}>
          <div
            className={styles.body}
            style={
              {
                "--axis": axis,
                "--rows-h": `${PAD + model.rows.length * ROW}px`,
                "--row": `${ROW}px`,
                "--bar": `${BAR}px`,
                "--pad": `${PAD}px`,
                "--axis-h": `${AXIS_H}px`,
              } as CSSProperties
            }
          >
            <div ref={labelsRef} className={styles.labels}>
              {model.rows.map((row) => {
                const mark = row.mark ?? modelMark(row.model);
                const sub = row.model ?? row.role;
                return (
                  <div key={row.id} id={`${uid}-row-${row.index}`} className={styles.label} style={{ "--c": row.color } as CSSProperties}>
                    <span className={styles.dot} aria-hidden="true" />
                    <span className={styles.labelText}>
                      <span className={styles.name}>{row.name}</span>
                      {sub ? (
                        <span className={styles.model}>
                          {mark ? (
                            <span className={styles.mark} aria-hidden="true">
                              {mark}
                            </span>
                          ) : null}
                          <span className={styles.modelName}>{sub}</span>
                        </span>
                      ) : null}
                    </span>
                  </div>
                );
              })}
            </div>

            <div className={styles.track}>
              <div ref={plotRef} className={styles.plot} data-path={path ? "" : undefined}>
                <div className={styles.grid} aria-hidden="true">
                  {ticks.map((v) => (
                    <span key={v} className={styles.gridline} style={{ left: `calc(${v} / var(--axis) * 100%)` }} />
                  ))}
                </div>

                <div className={styles.links} aria-hidden="true">
                  {liveLinks.map((l) => (
                    <span
                      key={l.index}
                      className={styles.link}
                      data-shape={l.shape}
                      data-dir={l.to > l.from ? "down" : "up"}
                      data-draw={animate || undefined}
                      data-hot={path?.links.has(l.index) || undefined}
                      style={linkStyle(model, l)}
                    />
                  ))}
                </div>

                {model.rows.map((row) => (
                  <div
                    key={row.id}
                    role="group"
                    aria-labelledby={`${uid}-row-${row.index}`}
                    className={styles.row}
                    style={{ "--c": row.color, top: `${PAD + row.index * ROW}px` } as CSSProperties}
                  >
                    {row.spans.filter(visible).map((bar) => {
                      const done = bar.end !== null && now >= bar.end - EPS;
                      return (
                        <SpanButton
                          key={bar.id}
                          bar={bar}
                          name={spanName(row, bar)}
                          state={done ? "done" : "active"}
                          failed={bar.failed && done}
                          pressed={pinned === bar.id}
                          dim={!!path && !path.bars.has(bar.id)}
                          tabStop={roverBar === bar}
                          api={api}
                        />
                      );
                    })}
                  </div>
                ))}

                <div className={styles.ports} aria-hidden="true">
                  {liveLinks.map((l) => (
                    <span
                      key={l.index}
                      className={styles.port}
                      data-draw={animate || undefined}
                      data-hot={path?.links.has(l.index) || undefined}
                      style={portStyle(model, l)}
                    />
                  ))}
                </div>

                <div className={styles.playhead} aria-hidden="true" data-settled={finished || undefined} />

                <div className={styles.axis} onPointerDown={onAxisDown} onPointerMove={onAxisMove} onPointerUp={onAxisUp} onPointerCancel={onAxisUp}>
                  {ticks.map((v) => (
                    <span key={v} className={styles.tick} style={{ left: `calc(${v} / var(--axis) * 100%)` }} aria-hidden="true">
                      {formatTick(v)}
                    </span>
                  ))}
                  {clock.phase === "live" ? null : (
                    <span
                      ref={knobRef}
                      className={styles.knob}
                      role="slider"
                      tabIndex={0}
                      aria-label="Run time"
                      aria-valuemin={0}
                      aria-valuemax={Number(axis.toFixed(1))}
                      aria-valuenow={Number(now.toFixed(1))}
                      aria-valuetext={`${formatTime(now)} of ${formatTime(axis)}`}
                      onKeyDown={onKnobKey}
                    />
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        <footer className={styles.footer}>
          {clock.phase === "live" ? null : (
            <div className={styles.controls}>
              <IconButton size="sm" variant="secondary" aria-label={clock.phase === "playing" ? "Pause" : finished ? "Replay" : "Play"} onClick={toggle}>
                <span className={styles.glyph} data-playing={clock.phase === "playing" || undefined} aria-hidden="true">
                  <PlayIcon className={styles.glyphPlay} />
                  <PauseIcon className={styles.glyphPause} />
                </span>
              </IconButton>
              <IconButton size="sm" variant="ghost" aria-label="Restart" onClick={restart}>
                <RotateCcwIcon width={16} height={16} />
              </IconButton>
              {speeds.length > 1 ? (
                <SegmentedControl
                  size="sm"
                  label="Playback speed"
                  options={speeds.map((s) => ({ value: String(s), label: `${s}x` }))}
                  value={String(speed)}
                  onValueChange={(v) => changeSpeed(Number(v))}
                />
              ) : null}
            </div>
          )}
          <ul className={styles.legend} aria-label="Legend">
            <li>
              <span className={styles.swatch} data-kind="thinking" aria-hidden="true" />
              Thinking
            </li>
            <li>
              <span className={styles.swatch} data-kind="tool" aria-hidden="true" />
              Tool call
            </li>
            <li>
              <span className={styles.swatch} data-kind="waiting" aria-hidden="true" />
              Waiting
            </li>
            {model.links.length ? (
              <li>
                <CornerDownRightIcon className={styles.legendIcon} />
                Handoff
              </li>
            ) : null}
            {hasFailed ? (
              <li>
                <CircleXIcon className={styles.legendFailed} />
                Failed
              </li>
            ) : null}
          </ul>
        </footer>
      </div>

      <SpanCard
        model={model}
        bar={cardBar && visible(cardBar) ? cardBar : null}
        axis={axis}
        layoutKey={layoutKey}
        reduced={reduced}
        rootRef={rootRef}
        plotRef={plotRef}
      />

      <p className={styles.srOnly} aria-live="polite">
        {message}
      </p>
    </section>
  );
}
