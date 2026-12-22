import { isComposing } from "@ui-sdk/core";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Spring, Ticker } from "../../lib/spring";
import { Swap as Crossfade } from "../../lib/swap";
import type { Metric, Range } from "./model";
import { OMEGA } from "./motion";
import {
  agoLabel,
  dayLabel,
  niceDomain,
  currentValue,
  scrubPoints,
  spoken,
  windowChange,
  windowLabel,
  windowStart,
  xTicks,
  type Domain,
  type Timeline,
} from "./metric-math";
import styles from "./metric-explorer.module.css";

// Plot geometry in px: room for the y labels on the left, the x labels below.
const LEFT = 52;
const RIGHT_PAD = 6;
const TOP = 8;
const BOTTOM_PAD = 28;
/** Half the date pill's width: how close to the plot edges its centre may go. */
const PILL_HALF = 48;
/** Axis labels fade out over the last 12px before they come within 4px of a plot edge. */
const EDGE_GAP = 4;
const EDGE_FADE = 12;
/** Seconds for an axis label to fade in or out when the tick set changes. */
const LABEL_FADE = 0.15;
const SVG_NS = "http://www.w3.org/2000/svg";

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** A series value at a fractional index, linear between days. */
function daily(series: readonly number[], i: number) {
  const f = clamp(i, 0, series.length - 1);
  const a = Math.floor(f);
  const b = Math.min(series.length - 1, a + 1);
  return series[a] + (series[b] - series[a]) * (f - a);
}

/** The same, read only at the weekly points that end today (`last`) and drawn straight between them. */
function weekly(series: readonly number[], i: number, last: number) {
  const b = last - 7 * Math.floor((last - i) / 7);
  const a = Math.max(0, b - 7);
  if (b === a) return series[a];
  return series[a] + (series[Math.min(last, b)] - series[a]) * clamp((i - a) / (b - a), 0, 1);
}

interface Label {
  el: SVGTextElement;
  presence: number;
  target: 0 | 1;
}

interface View {
  timeline: Timeline;
  series: readonly number[];
  domain: Domain;
  range: Range;
}

/**
 * Owns every moving part of the chart. React renders the frame and the scrub marks; this steps the
 * springs (window start, y domain, metric morph) in one requestAnimationFrame loop and writes path
 * data, dot positions and axis labels straight to the DOM.
 */
class ChartEngine {
  w = 0;
  h = 0;
  reduced = false;
  scrub: number | null = null;
  start = new Spring(0, { omega: OMEGA, eps: 0.0005 });
  lo = new Spring(0, { omega: OMEGA, eps: 1e-6 });
  hi = new Spring(0, { omega: OMEGA, eps: 1e-6 });
  /** Progress of a metric morph: the line blends from the old metric's pixels to the new one's. */
  mix = new Spring(1, { omega: OMEGA, eps: 0.0005 });
  /** 0 draws every day, 1 draws straight between weekly points, as the 12-month view does. */
  smooth = new Spring(0, { omega: OMEGA, eps: 0.0005 });
  series: readonly number[] = [];
  from: { series: readonly number[]; lo: number; hi: number } | null = null;
  labels = new Map<number, Label>();
  view: View | null = null;
  el = {
    cur: null as SVGPathElement | null,
    prev: null as SVGPathElement | null,
    end: null as SVGCircleElement | null,
    axis: null as SVGGElement | null,
    cross: null as SVGLineElement | null,
    curDot: null as SVGCircleElement | null,
    prevDot: null as SVGCircleElement | null,
    pill: null as HTMLDivElement | null,
  };
  private ticker = new Ticker((dt) => this.frame(dt));

  setView(next: View) {
    const prev = this.view;
    this.view = next;
    const animate = !!prev && !this.reduced;
    if (!prev || next.series !== prev.series) {
      // A metric switch morphs pixel to pixel, so the new metric's domain applies at once.
      this.from = animate ? { series: this.series, lo: this.lo.x, hi: this.hi.x } : null;
      this.series = next.series;
      this.lo.snap(next.domain.lo);
      this.hi.snap(next.domain.hi);
      this.mix.snap(animate ? 0 : 1);
      this.mix.target = 1;
    } else {
      this.lo.target = next.domain.lo;
      this.hi.target = next.domain.hi;
    }
    this.start.target = windowStart(next.timeline, next.range);
    this.smooth.target = next.range.step === 7 ? 1 : 0;
    if (!animate) {
      this.start.snap();
      this.lo.snap();
      this.hi.snap();
      this.mix.snap(1);
      this.smooth.snap();
    }
    this.setTicks(animate);
    this.draw();
    if (animate) this.ticker.kick();
  }

  private widths = new Map<string, number>();
  private measure = (label: string) => {
    let w = this.widths.get(label);
    if (w === undefined && this.el.axis) {
      const probe = document.createElementNS(SVG_NS, "text");
      probe.setAttribute("class", styles.axis);
      probe.style.opacity = "0";
      probe.textContent = label;
      this.el.axis.append(probe);
      w = probe.getComputedTextLength();
      probe.remove();
      if (w > 0) this.widths.set(label, w);
    }
    return w ?? label.length * 7;
  };

  /** Ticks for the target window at this width; ticks that stay keep their element. */
  private setTicks(animate: boolean) {
    const axis = this.el.axis;
    if (!axis || !this.view || !this.w) return;
    const ticks = xTicks(this.view.timeline, this.view.range, this.w - RIGHT_PAD - LEFT, this.measure);
    const keep = new Set(ticks.map((t) => t.index));
    for (const [index, label] of this.labels) {
      if (keep.has(index)) label.target = 1;
      else if (animate) label.target = 0;
      else {
        label.el.remove();
        this.labels.delete(index);
      }
    }
    for (const t of ticks) {
      const kept = this.labels.get(t.index);
      if (kept) {
        if (kept.el.textContent !== t.label) kept.el.textContent = t.label;
        continue;
      }
      const el = document.createElementNS(SVG_NS, "text");
      el.setAttribute("class", styles.axis);
      el.setAttribute("text-anchor", "middle");
      el.textContent = t.label;
      this.labels.set(t.index, { el, presence: animate ? 0 : 1, target: 1 });
    }
    // Keep the labels in date order in the DOM.
    for (const [, label] of [...this.labels].sort((x, y) => x[0] - y[0])) axis.append(label.el);
  }

  resize(w: number, h: number) {
    const first = !this.w;
    this.w = w;
    this.h = h;
    this.setTicks(!first && !this.reduced);
    this.draw();
    if (!first) this.ticker.kick();
  }

  /** Web fonts change label widths, so ticks are chosen again once they load. */
  refit() {
    this.widths.clear();
    this.setTicks(false);
    this.draw();
  }

  setReduced(reduced: boolean) {
    this.reduced = reduced;
    if (reduced) {
      this.start.snap();
      this.lo.snap();
      this.hi.snap();
      this.mix.snap(1);
      this.smooth.snap();
      this.draw();
    }
  }

  stop() {
    this.ticker.stop();
  }

  private frame(dt: number) {
    const springs = [this.start, this.lo, this.hi, this.mix, this.smooth];
    for (const s of springs) s.step(dt);
    let fading = false;
    for (const [index, label] of this.labels) {
      const delta = dt / LABEL_FADE;
      label.presence = label.target ? Math.min(1, label.presence + delta) : Math.max(0, label.presence - delta);
      if (label.presence !== label.target) fading = true;
      else if (!label.target) {
        label.el.remove();
        this.labels.delete(index);
      }
    }
    this.draw();
    return fading || !springs.every((s) => s.resting);
  }

  draw() {
    const { w, h, el } = this;
    if (!w || !h || !this.view) return;
    const right = w - RIGHT_PAD;
    const bottom = h - BOTTOM_PAD;
    const s = this.start.x;
    const last = this.view.timeline.last;
    const xOf = (i: number) => LEFT + ((i - s) / (last - s)) * (right - LEFT);
    const yIn = (v: number, lo: number, hi: number) => TOP + (1 - (v - lo) / (hi - lo)) * (bottom - TOP);
    const m = this.mix.x;
    const from = m < 1 ? this.from : null;
    const k = this.smooth.x;
    const at = (series: readonly number[], i: number) =>
      k <= 0 ? daily(series, i) : k >= 1 ? weekly(series, i, last) : daily(series, i) + (weekly(series, i, last) - daily(series, i)) * k;
    const yAt = (i: number) => {
      const to = yIn(at(this.series, i), this.lo.x, this.hi.x);
      if (!from) return to;
      const was = yIn(at(from.series, i), from.lo, from.hi);
      return was + (to - was) * m;
    };
    // The dashed line is the same position one window earlier; during a range change the
    // offset follows the animated window.
    const back = last - s + 1;
    const first = Math.max(Math.ceil(back), Math.floor(s) - 1);
    let cur = "";
    let prev = "";
    for (let i = first; i <= last; i++) {
      const x = xOf(i).toFixed(1);
      cur += `${cur ? "L" : "M"}${x} ${yAt(i).toFixed(1)}`;
      prev += `${prev ? "L" : "M"}${x} ${yAt(i - back).toFixed(1)}`;
    }
    el.cur?.setAttribute("d", cur);
    el.prev?.setAttribute("d", prev);
    if (el.end) {
      el.end.setAttribute("cx", String(right));
      el.end.setAttribute("cy", String(yAt(last)));
    }

    for (const [index, label] of this.labels) {
      const x = xOf(index);
      const edge = Math.min(x - LEFT, right - x);
      const fade = clamp((edge - EDGE_GAP) / EDGE_FADE, 0, 1);
      label.el.setAttribute("y", String(h - 8));
      label.el.style.transform = `translateX(${x}px)`;
      label.el.style.opacity = String(+(fade * label.presence).toFixed(4));
    }

    if (this.scrub !== null) {
      const i = this.scrub;
      const x = xOf(i);
      const line = String(Math.round(x) + 0.5);
      el.cross?.setAttribute("x1", line);
      el.cross?.setAttribute("x2", line);
      el.cross?.setAttribute("y1", String(TOP));
      el.cross?.setAttribute("y2", String(bottom));
      el.curDot?.setAttribute("cx", String(x));
      el.curDot?.setAttribute("cy", String(yAt(i)));
      el.prevDot?.setAttribute("cx", String(x));
      el.prevDot?.setAttribute("cy", String(yAt(i - back)));
      if (el.pill) {
        el.pill.style.top = `${bottom + 5}px`;
        el.pill.style.transform = `translateX(${clamp(x, LEFT + PILL_HALF, right - PILL_HALF)}px)`;
      }
    }
  }

  /** The scrub point under a pointer, snapped to the range's daily or weekly points. */
  pointAt(fraction: number, timeline: Timeline, range: Range) {
    const s = this.start.x;
    const raw = s + clamp(fraction, 0, 1) * (timeline.last - s);
    const first = scrubPoints(timeline, range)[0];
    return clamp(first + range.step * Math.round((raw - first) / range.step), first, timeline.last);
  }
}

/** Text that blurs out while its replacement rises in, used for the y-axis labels. */
function Swap({ text, reduced }: { text: string; reduced: boolean }) {
  return (
    <Crossfade
      swapKey={text}
      reduced={reduced}
      className={styles.swap}
      onEnter={(el) =>
        el.animate(
          [
            { opacity: 0, filter: "blur(4px)", transform: "translateY(0.3em)" },
            { opacity: 1, filter: "blur(0px)", transform: "none" },
          ],
          { duration: 220, delay: 120, easing: "cubic-bezier(0.16, 1, 0.3, 1)", fill: "backwards" },
        )
      }
      onExit={(el) =>
        el.animate(
          [
            { opacity: 1, filter: "blur(0px)" },
            { opacity: 0, filter: "blur(2px)" },
          ],
          { duration: 150, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" },
        )
      }
    >
      {text}
    </Crossfade>
  );
}

interface MetricChartProps {
  timeline: Timeline;
  metric: Metric;
  range: Range;
  scrub: number | null;
  onScrub: (index: number | null) => void;
  reduced: boolean;
  id: string;
}

export function MetricChart({ timeline, metric, range, scrub, onScrub, reduced, id }: MetricChartProps) {
  const chart = useRef<HTMLDivElement>(null);
  const engineRef = useRef<ChartEngine | null>(null);
  if (!engineRef.current) engineRef.current = new ChartEngine();
  const engine = engineRef.current;
  const [size, setSize] = useState({ w: 0, h: 0 });

  const last = timeline.last;
  const domain = niceDomain(timeline, metric, range);
  const points = scrubPoints(timeline, range);
  const tableId = `${id}-table`;
  const change = windowChange(timeline, metric, range);
  const how = metric.aggregate ?? "last";
  // A level reads as today's change; a total or mean names the window's figure first.
  const windowSentence = how === "last"
    ? `${change.words[0].toUpperCase()}${change.words.slice(1)} vs ${agoLabel(range, metric)}`
    : `${how === "sum" ? "In total" : "On average"} ${spoken(metric, currentValue(timeline, metric, range))}, ${change.words} vs ${agoLabel(range, metric)}`;
  const s = metric.series;
  const now = scrub ?? last;

  const right = size.w - RIGHT_PAD;
  const bottom = size.h - BOTTOM_PAD;
  const gridY = (k: number) => Math.round(TOP + (k * (bottom - TOP)) / 4) + 0.5;

  useLayoutEffect(() => {
    const el = chart.current!;
    const ro = new ResizeObserver(() => {
      const w = Math.round(el.clientWidth);
      const h = Math.round(el.clientHeight);
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
      engine.resize(w, h);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      engine.stop();
    };
  }, [engine]);

  useLayoutEffect(() => engine.setReduced(reduced), [engine, reduced]);

  useLayoutEffect(() => {
    let alive = true;
    document.fonts?.ready.then(() => alive && engine.refit());
    return () => {
      alive = false;
    };
  }, [engine]);

  useLayoutEffect(() => {
    engine.setView({ timeline, series: metric.series, domain: niceDomain(timeline, metric, range), range });
  }, [engine, timeline, metric, range]);

  useLayoutEffect(() => {
    engine.scrub = scrub;
    engine.draw();
  });

  const step = (dir: -1 | 1) => {
    const k = points.indexOf(now);
    return points[clamp((k < 0 ? points.length - 1 : k) + dir, 0, points.length - 1)];
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (isComposing(e)) return;
    let next: number | null = null;
    if (e.key === "ArrowRight") next = step(1);
    else if (e.key === "ArrowLeft") next = step(-1);
    else if (e.key === "Home") next = points[0];
    else if (e.key === "End") next = last;
    else if (e.key === "Escape" && scrub !== null) {
      e.preventDefault();
      e.stopPropagation();
      onScrub(null);
      return;
    }
    if (next === null) return;
    e.preventDefault();
    onScrub(next);
  };

  const onPointer = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    onScrub(engine.pointAt((e.clientX - r.left) / r.width, timeline, range));
  };

  const set = <K extends keyof ChartEngine["el"]>(key: K) => (node: ChartEngine["el"][K] | null) => {
    engine.el[key] = node as ChartEngine["el"][K];
  };

  const valueText = (i: number) =>
    `${dayLabel(timeline, i, true)}: ${metric.format(s[i])}. ${dayLabel(timeline, i - range.days, true)}: ${metric.format(s[i - range.days])}`;

  return (
    <>
      <div ref={chart} className={styles.chart}>
        <svg
          className={styles.svg}
          width={size.w}
          height={size.h}
          viewBox={`0 0 ${size.w} ${size.h}`}
          role="img"
          aria-label={`Line chart of ${metric.label} over the last ${range.span}, from ${metric.format(s[points[0]])} on ${dayLabel(timeline, points[0], true)} to ${metric.format(s[last])} today. ${windowSentence}. A dashed line shows the previous ${range.span}.`}
          aria-describedby={tableId}
        >
          <defs>
            <clipPath id={`${tableId}-clip`}>
              <rect x={LEFT - 3} y={0} width={Math.max(0, size.w - LEFT)} height={size.h} />
            </clipPath>
          </defs>
          <g aria-hidden="true">
            {size.w > 0 &&
              [0, 1, 2, 3, 4].map((k) => (
                <line
                  key={k}
                  className={k === 4 ? styles.baseline : styles.gridLine}
                  x1={LEFT}
                  x2={right}
                  y1={gridY(k)}
                  y2={gridY(k)}
                />
              ))}
            <g ref={set("axis")} />
            <g clipPath={`url(#${tableId}-clip)`}>
              <path ref={set("prev")} className={styles.prevLine} />
              <path ref={set("cur")} className={styles.curLine} />
            </g>
            {scrub === null ? (
              <circle ref={set("end")} className={styles.endDot} r={3.5} />
            ) : (
              <g>
                <line ref={set("cross")} className={styles.crossLine} />
                <circle ref={set("prevDot")} className={styles.prevDot} r={3} />
                <circle ref={set("curDot")} className={styles.curDot} r={4} />
              </g>
            )}
          </g>
        </svg>
        <div className={styles.yLabels} aria-hidden="true">
          {size.h > 0 &&
            [0, 1, 2, 3, 4].map((k) => (
              <span key={k} className={styles.yLabel} style={{ top: gridY(4 - k) }}>
                <Swap text={metric.formatTick(domain.lo + k * domain.step, domain.step)} reduced={reduced} />
              </span>
            ))}
        </div>
        <div
          className={styles.hit}
          tabIndex={0}
          role="slider"
          aria-label={`Scrub ${metric.label}`}
          aria-orientation="horizontal"
          aria-valuemin={points[0]}
          aria-valuemax={last}
          aria-valuenow={now}
          aria-valuetext={valueText(now)}
          style={{ left: LEFT, right: RIGHT_PAD, height: Math.max(0, bottom) }}
          onPointerDown={onPointer}
          onPointerMove={onPointer}
          onPointerLeave={() => onScrub(null)}
          onPointerCancel={() => onScrub(null)}
          onFocus={(e) => {
            // Keyboard focus shows today's point; a click has already placed the scrubber.
            if (scrub === null && e.currentTarget.matches(":focus-visible")) onScrub(last);
          }}
          onBlur={() => onScrub(null)}
          onKeyDown={onKeyDown}
        />
        {scrub !== null && (
          <div ref={set("pill")} className={styles.pillAnchor} aria-hidden="true">
            <span className={styles.pill}>{dayLabel(timeline, scrub, true)}</span>
          </div>
        )}
      </div>
      <div className={styles.srOnly}>
        <table id={tableId}>
          <caption>
            {metric.label}, {windowLabel(timeline, range)}, with the same day in the previous period
          </caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">{metric.label}</th>
              <th scope="col">Previous period</th>
            </tr>
          </thead>
          <tbody>
            {points.map((i) => (
              <tr key={i}>
                <th scope="row">{dayLabel(timeline, i, true)}</th>
                <td>{metric.format(s[i])}</td>
                <td>{metric.format(s[i - range.days])}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
