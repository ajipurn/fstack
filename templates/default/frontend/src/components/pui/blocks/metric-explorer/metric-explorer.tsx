"use client";

import { groupIndex } from "../../lib/keyboard";
import "../../lib/pui-foundation.css";
import { Fragment, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { AnimatedCounter } from "../../lib/animated-counter";
import { Spring, Ticker } from "../../lib/spring";
import { useReducedMotion } from "../../lib/use-reduced-motion";
import SegmentedControl from "../../segmented-control/segmented-control";
import { MetricChart } from "./metric-chart";
import {
  agoLabel,
  compare,
  currentValue,
  dayLabel,
  spoken,
  sparkPoints,
  timelineOf,
  windowChange,
  windowLabel,
  type Comparison,
  type Timeline,
} from "./metric-math";
import { DEFAULT_RANGES, type Metric, type Range } from "./model";
import { OMEGA, useIndicator } from "./motion";
import styles from "./metric-explorer.module.css";

export { DEFAULT_RANGES } from "./model";
export type { Metric, Range } from "./model";

export interface MetricExplorerProps {
  /** The heading over the cards. */
  title: string;
  /** A line under the title, such as the source and when it was updated. */
  subtitle?: string;
  /** The metrics, one card each. Every series holds one value per day and ends on `endDate`; each must reach back twice the longest range. */
  metrics: readonly Metric[];
  /** The UTC day of every series' last value: "today" on the cards and the chart. */
  endDate: Date;
  /** The windows the range control offers. */
  ranges?: readonly Range[];
  /** The selected range's id (controlled). */
  range?: string;
  /** The range the explorer starts on (uncontrolled). Defaults to the first range. */
  defaultRange?: string;
  onRangeChange?: (range: string) => void;
  className?: string;
}

const summary = (t: Timeline, metric: Metric, range: Range) =>
  `${metric.label}, last ${range.span}: ${spoken(metric, currentValue(t, metric, range))}, ${windowChange(t, metric, range).words} vs ${agoLabel(range, metric)}`;

/** A window's figure: a dash on screen and "no data" to a screen reader when the window has none. */
function Figure({ metric, value }: { metric: Metric; value: number | null }) {
  if (value !== null) return <>{metric.format(value)}</>;
  return (
    <>
      <span aria-hidden="true">—</span>
      <span className={styles.srOnly}>no data</span>
    </>
  );
}

function ArrowUpRight() {
  return (
    <svg width="var(--pui-icon-xs)" height="var(--pui-icon-xs)" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="var(--pui-icon-stroke, 2)" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 7h10v10" />
      <path d="M7 17 17 7" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="var(--pui-icon-md)" height="var(--pui-icon-md)" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="var(--pui-icon-stroke, 2)" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

/**
 * Arrow and figure in the tone's colour; the arrow turns to point the way the number moved. A screen reader hears the
 * words instead of the signs: "up 1.2%" for "+1.2%", "down 1.1 points" for "−1.1 pts".
 */
function Change({ change, counter, reduced }: { change: Comparison; counter?: boolean; reduced: boolean }) {
  return (
    <span className={styles.change} data-tone={change.tone} data-direction={change.direction}>
      {change.direction !== "none" && (
        <span className={styles.arrow} aria-hidden="true">
          <ArrowUpRight />
        </span>
      )}
      <span className={styles.num} aria-hidden="true">
        {counter ? <AnimatedCounter value={change.text} reduced={reduced} /> : change.text}
      </span>
      <span className={styles.srOnly}>{change.words}</span>
    </span>
  );
}

/** Every option stacked in one cell; the active one is shown, the rest fade out and stay hidden. */
function Layers({ active, children }: { active: number; children: ReactNode[] }) {
  return (
    <span className={styles.layers}>
      {children.map((child, k) => (
        <span key={k} className={styles.layer} data-state={k === active ? "on" : "idle"} aria-hidden={k === active ? undefined : true}>
          {child}
        </span>
      ))}
    </span>
  );
}

function Spark({ timeline, metric, range }: { timeline: Timeline; metric: Metric; range: Range }) {
  const points = sparkPoints(timeline, range);
  const values = points.map((i) => metric.series[i]);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const y = (v: number) => 30 - ((v - min) / (max - min || 1)) * 28;
  const d = values.length === 1 ? `M0 ${y(min)}H100` : values.map((v, k) =>
    `${k ? "L" : "M"}${((k / (values.length - 1)) * 100).toFixed(2)} ${y(v).toFixed(2)}`).join("");
  return (
    <span className={styles.spark} aria-hidden="true">
      <svg viewBox="0 0 100 32" preserveAspectRatio="none">
        <path d={d} />
      </svg>
      <span className={styles.sparkEnd} style={{ top: `${(y(values[values.length - 1]) / 32) * 100}%` }} />
    </span>
  );
}

/** Where the shared surface and the header were before a layout change, for the morph. */
interface Morph {
  from: DOMRect;
  headerTop: number;
}

/**
 * Metric cards with a sparkline and the change over the chosen window. A card opens a chart of its metric with the
 * previous period dashed behind it, a scrubber, and tabs to the other metrics; the card's surface morphs into the panel.
 */
export function MetricExplorer({
  title,
  subtitle,
  metrics,
  endDate,
  ranges = DEFAULT_RANGES,
  range: rangeProp,
  defaultRange,
  onRangeChange,
  className,
}: MetricExplorerProps) {
  const id = useId();
  const reduced = useReducedMotion();
  const [open, setOpen] = useState(false);
  const [chosen, setActive] = useState(0);
  const [ownRange, setOwnRange] = useState(defaultRange ?? ranges[0].id);
  const [scrub, setScrub] = useState<number | null>(null);
  const [live, setLive] = useState("");
  const rangeId = rangeProp ?? ownRange;
  const range = ranges.find((r) => r.id === rangeId) ?? ranges[0];
  const active = Math.max(0, Math.min(chosen, metrics.length - 1));
  const metric = metrics[active];
  const end = endDate.getTime();
  const length = metrics[0]?.series.length ?? 1;
  const timeline = useMemo(() => timelineOf(new Date(end), length), [end, length]);

  const header = useRef<HTMLElement>(null);
  const panelSurface = useRef<HTMLDivElement>(null);
  const cells = useRef<(HTMLLIElement | null)[]>([]);
  const cards = useRef<(HTMLButtonElement | null)[]>([]);
  const cardSurfaces = useRef<(HTMLSpanElement | null)[]>([]);
  const tablist = useRef<HTMLDivElement>(null);
  const highlight = useRef<HTMLSpanElement>(null);
  const morph = useRef<Morph | null>(null);
  const morphing = useRef<{ ticker: Ticker; done: () => void } | null>(null);

  useIndicator(tablist, highlight, '[role="tab"]', active, reduced);

  /** Records where the visible surface is now, transforms included, so a reversed morph starts there. */
  const capture = (surface: HTMLElement | null | undefined) => {
    if (!surface || !header.current) return;
    morph.current = { from: surface.getBoundingClientRect(), headerTop: header.current.getBoundingClientRect().top };
  };

  const openChart = (k: number) => {
    capture(cardSurfaces.current[k]);
    setActive(k);
    setScrub(null);
    setOpen(true);
    setLive(summary(timeline, metrics[k], range));
  };

  const closeChart = () => {
    capture(panelSurface.current);
    setScrub(null);
    setOpen(false);
    setLive(`Chart closed. ${metrics.length} metrics shown.`);
  };

  const selectMetric = (k: number) => {
    setActive(k);
    setScrub(null);
    setLive(summary(timeline, metrics[k], range));
  };

  const selectRange = (id: string) => {
    const next = ranges.find((r) => r.id === id) ?? range;
    if (rangeProp === undefined) setOwnRange(id);
    onRangeChange?.(id);
    setScrub(null);
    setLive(summary(timeline, metric, next));
  };

  // The card's surface and the panel's surface are one shape: after the swap, the new surface
  // starts at the old one's box and springs to its own, keeping its corners round while scaled.
  // Only the swap between cards and panel morphs; the rest of the state is read as it is then.
  useLayoutEffect(() => {
    const m = morph.current;
    morph.current = null;
    if (!m) return;
    if (open) tablist.current?.querySelectorAll<HTMLElement>('[role="tab"]')[active]?.focus({ preventScroll: true });
    else cards.current[active]?.focus({ preventScroll: true });
    morphing.current?.ticker.stop();
    morphing.current?.done();
    const surface = open ? panelSurface.current : cardSurfaces.current[active];
    const cell = open ? null : cells.current[active];
    const head = header.current;
    if (!surface || !head || reduced) return;
    const to = surface.getBoundingClientRect();
    const radius = parseFloat(getComputedStyle(surface).borderTopLeftRadius);
    const headerShift = m.headerTop - head.getBoundingClientRect().top;
    const { from } = m;
    const frame = (p: number) => {
      const q = 1 - p;
      const w = to.width + (from.width - to.width) * q;
      const h = to.height + (from.height - to.height) * q;
      const sx = w / to.width;
      const sy = h / to.height;
      surface.style.transform = `translate(${(from.left - to.left) * q}px, ${(from.top - to.top) * q}px) scale(${sx}, ${sy})`;
      surface.style.borderRadius = `${radius / sx}px / ${radius / sy}px`;
      head.style.transform = headerShift ? `translateY(${headerShift * q}px)` : "";
    };
    const done = () => {
      surface.style.transform = "";
      surface.style.borderRadius = "";
      head.style.transform = "";
      cell?.removeAttribute("data-morphing");
      morphing.current = null;
    };
    const p = new Spring(0, { omega: OMEGA, eps: 0.0005 });
    p.target = 1;
    const ticker = new Ticker((dt) => {
      p.step(dt);
      frame(p.x);
      if (!p.resting) return true;
      done();
      return false;
    });
    cell?.setAttribute("data-morphing", "");
    frame(0);
    ticker.kick();
    morphing.current = { ticker, done };
  }, [open]);

  useLayoutEffect(() => () => morphing.current?.ticker.stop(), []);

  const onTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const next = groupIndex(e, active, metrics.length);
    if (next < 0) return;
    e.preventDefault();
    selectMetric(next);
    tablist.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };

  const onPanelKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    if (scrub !== null) setScrub(null);
    else closeChart();
  };

  return (
    <section className={[styles.root, className].filter(Boolean).join(" ")} aria-labelledby={`${id}-title`}>
      <header ref={header} className={styles.header}>
        <h2 id={`${id}-title`}>{title}</h2>
        {subtitle && <p>{subtitle}</p>}
      </header>

      {open && metric ? (
        <div className={styles.panel} onKeyDown={onPanelKeyDown}>
          <div ref={panelSurface} className={styles.surface} aria-hidden="true" />
          <div className={styles.panelBody}>
            <div ref={tablist} className={styles.tabs} role="tablist" aria-label="Metric" onKeyDown={onTabKeyDown}>
              <span ref={highlight} className={styles.tabHighlight} aria-hidden="true" />
              {metrics.map((m, k) => (
                <button
                  key={m.id}
                  id={`${id}-tab-${m.id}`}
                  type="button"
                  role="tab"
                  className={styles.tab}
                  aria-selected={k === active}
                  aria-controls={`${id}-panel`}
                  tabIndex={k === active ? 0 : -1}
                  onClick={() => selectMetric(k)}
                >
                  <span>{m.tab}</span>
                  <span className={styles.tabValue}><Figure metric={m} value={currentValue(timeline, m, range)} /></span>
                </button>
              ))}
            </div>
            <button type="button" className={styles.close} aria-label="Close chart" aria-keyshortcuts="Escape" onClick={closeChart}>
              <CloseIcon />
            </button>

            <div className={styles.view} id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-tab-${metric.id}`}>
              <div className={styles.readout}>
                <div className={styles.figures}>
                  <h3 className={styles.panelLabel}>
                    <Layers active={active}>{metrics.map((m) => m.label)}</Layers>
                  </h3>
                  <p className={styles.panelValue}>
                    <Layers active={active}>
                      {metrics.map((m, k) => (k === active && scrub !== null
                        ? m.format(m.series[scrub])
                        : <Figure key={m.id} metric={m} value={currentValue(timeline, m, range)} />))}
                    </Layers>
                  </p>
                  <p className={styles.panelChange}>
                    <Layers active={active}>
                      {metrics.map((m, k) => {
                        const scrubbed = k === active && scrub !== null;
                        const change = scrubbed ? compare(m, m.series[scrub], m.series[scrub - range.days]) : windowChange(timeline, m, range);
                        return (
                          <Fragment key={m.id}>
                            <Change change={change} counter={k === active && !scrubbed} reduced={reduced} />
                            <span className={styles.muted}>
                              {scrubbed ? `${dayLabel(timeline, scrub)} vs ${dayLabel(timeline, scrub - range.days)}` : `vs ${agoLabel(range, m)}`}
                            </span>
                          </Fragment>
                        );
                      })}
                    </Layers>
                  </p>
                </div>
                <div>
                  <SegmentedControl
                    label="Chart range"
                    options={ranges.map((r) => ({ value: r.id, label: r.label }))}
                    value={range.id}
                    onValueChange={selectRange}
                  />
                </div>
              </div>

              <p className={styles.legend} aria-hidden="true">
                <span className={styles.key}>
                  <span className={styles.keyLine} />
                  This period
                </span>
                <span className={styles.key}>
                  <span className={styles.keyDash} />
                  Previous period
                </span>
                <span className={styles.window}>
                  <Layers active={ranges.indexOf(range)}>{ranges.map((r) => windowLabel(timeline, r))}</Layers>
                </span>
              </p>

              <MetricChart timeline={timeline} metric={metric} range={range} scrub={scrub} onScrub={setScrub} reduced={reduced} id={id} />

              <p className={styles.definition}>
                <Layers active={active}>{metrics.map((m) => m.definition)}</Layers>
              </p>
            </div>
          </div>
        </div>
      ) : (
        <ul className={styles.grid}>
          {metrics.map((m, k) => {
            const change = windowChange(timeline, m, range);
            return (
              <li key={m.id} ref={(el) => void (cells.current[k] = el)} className={styles.cell}>
                <button
                  ref={(el) => void (cards.current[k] = el)}
                  type="button"
                  className={styles.card}
                  aria-describedby={`${id}-opens`}
                  onClick={() => openChart(k)}
                >
                  <span ref={(el) => void (cardSurfaces.current[k] = el)} className={styles.surface} aria-hidden="true" />
                  <span className={styles.cardBody}>
                    <span className={styles.cardLabel}>{m.label}</span>
                    <span className={styles.cardValue}><Figure metric={m} value={currentValue(timeline, m, range)} /></span>
                    <span className={styles.cardChange}>
                      <Change change={change} reduced={reduced} />
                      <span className={styles.muted}>
                        <span className={styles.srOnly}>over </span>
                        {range.span}
                      </span>
                    </span>
                    <Spark timeline={timeline} metric={m} range={range} />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {/* A card's name is what it shows, "Spend $65.10 up 13.0% over 7 days"; this says what pressing it does. */}
      <span id={`${id}-opens`} hidden>
        Opens a chart of this metric
      </span>
      <p className={styles.srOnly} aria-live="polite">
        {live}
      </p>
    </section>
  );
}
