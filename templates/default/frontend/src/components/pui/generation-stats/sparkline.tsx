import { useEffect, useRef, useState } from "react";
import type { GenerationStatus } from "./types";

const SAMPLE_MS = 160;
const MAX_POINTS = 48;
/** The line spans at least this many intervals, so a short run draws from the left and grows rightward. */
const MIN_SPAN = 23;
const SMOOTHING = 0.5;
const X0 = 2.5;
const X1 = 53.5;
const BASE = 17.5;
const HEIGHT = 15;

/** Over the cap, neighbours merge pairwise so the series keeps the whole run's shape. */
function compress(series: number[]) {
  if (series.length <= MAX_POINTS) return series;
  const out: number[] = [];
  for (let i = 0; i < series.length; i += 2) out.push(i + 1 < series.length ? (series[i] + series[i + 1]) / 2 : series[i]);
  return out;
}

/** Reads the output rate every 160ms while outputTokens grows during a stream, smoothed. A new request clears it. */
function useSpeedSeries(status: GenerationStatus, outputTokens: number) {
  const [series, setSeries] = useState<number[]>([]);
  const tokens = useRef(outputTokens);
  tokens.current = outputTokens;

  useEffect(() => {
    if (status === "waiting" || status === "idle") setSeries([]);
    if (status !== "streaming") return;
    let last = tokens.current;
    let lastAt = performance.now();
    let smooth: number | null = null;
    const id = setInterval(() => {
      const grown = tokens.current - last;
      if (grown <= 0) return;
      const now = performance.now();
      const rate = grown / ((now - lastAt) / 1000);
      smooth = smooth == null ? rate : smooth + SMOOTHING * (rate - smooth);
      last = tokens.current;
      lastAt = now;
      const reading = smooth;
      setSeries((s) => compress([...s, reading]));
    }, SAMPLE_MS);
    return () => clearInterval(id);
  }, [status]);

  return series;
}

interface SparklineProps {
  status: GenerationStatus;
  outputTokens: number;
  /** Readings in tokens per second, oldest first. Without them the series is sampled from outputTokens. */
  samples?: number[];
  className: string;
  baseClassName: string;
  lineClassName: string;
  dotClassName: string;
}

/** The speed sparkline: a hairline base, the smoothed series scaled to its peak, and a dot on the latest reading. */
export function Sparkline({ status, outputTokens, samples, className, baseClassName, lineClassName, dotClassName }: SparklineProps) {
  const sampled = useSpeedSeries(status, outputTokens);
  const series = samples ?? sampled;
  const peak = Math.max(...series, 0) * 1.1;
  const step = (X1 - X0) / Math.max(series.length - 1, MIN_SPAN);
  const points = peak > 0 ? series.map((v, i) => [X0 + i * step, BASE - (HEIGHT * v) / peak] as const) : [];
  const last = points.at(-1);
  return (
    <svg className={className} width="56" height="20" viewBox="0 0 56 20" fill="none" aria-hidden="true">
      <line x1={X0} x2={X1} y1={BASE} y2={BASE} className={baseClassName} />
      {points.length > 1 && last && (
        <>
          <path d={points.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`).join("")} className={lineClassName} />
          <circle cx={last[0]} cy={last[1]} r="2" className={dotClassName} />
        </>
      )}
    </svg>
  );
}
