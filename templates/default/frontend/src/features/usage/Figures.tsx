import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { clock, count, ms, percent, shortDay, tokens, usd } from "../../lib/format";
import type { Capability, UsageSummary } from "../../lib/types";
import { BarChart, ChartSkeleton, cn, Morph, Skeleton } from "../../ui";

type Day = UsageSummary["by_day"][number];
type Totals = UsageSummary["totals"];

/** One figure: its tile (label, the range's value, a line under it) and the chart it opens. */
type Figure = {
  id: "requests" | "units" | "spend" | "latency";
  label: string;
  value: (t: Totals) => string;
  hint: (t: Totals, days: number) => ReactNode;
  chart: string;
  day: (d: Day) => number;
  format: (value: number) => string;
  note?: (t: Totals) => ReactNode;
};

/** What a request is measured in: tokens, or what transcription heard and speech said. */
const UNITS: Record<Capability | "", Omit<Figure, "id" | "note">> = {
  "": {
    label: "Tokens",
    value: (t) => tokens(t.input_tokens + t.output_tokens),
    hint: (t) => `${tokens(t.input_tokens)} in · ${tokens(t.output_tokens)} out`,
    chart: "Tokens in and out, by day",
    day: (d) => d.tokens,
    format: tokens,
  },
  text: {
    label: "Tokens",
    value: (t) => tokens(t.input_tokens + t.output_tokens),
    hint: (t) => `${tokens(t.input_tokens)} in · ${tokens(t.output_tokens)} out`,
    chart: "Tokens in and out, by day",
    day: (d) => d.tokens,
    format: tokens,
  },
  transcribe: {
    label: "Audio heard",
    value: (t) => clock(t.audio_seconds),
    hint: (t) => `${tokens(t.input_tokens)} tokens in`,
    chart: "Audio transcribed, by day",
    day: (d) => d.audio_seconds,
    format: clock,
  },
  speech: {
    label: "Characters spoken",
    value: (t) => count(t.characters),
    hint: (t) => `${tokens(t.output_tokens)} tokens out`,
    chart: "Characters turned into speech, by day",
    day: (d) => d.characters,
    format: count,
  },
};

function figuresFor(capability: Capability | ""): Figure[] {
  return [
    {
      id: "requests",
      label: "Requests",
      value: (t) => count(t.calls),
      hint: (t) => (t.errors ? <span className="text-danger">{percent(t.error_rate)} errors</span> : "No errors"),
      chart: "Requests, by day",
      day: (d) => d.calls,
      format: count,
    },
    { id: "units", ...UNITS[capability] },
    {
      id: "spend",
      label: "Spend",
      value: (t) => usd(t.cost_usd),
      hint: (t, days) => (t.unpriced_calls ? <span className="text-warn">{count(t.unpriced_calls)} unpriced</span> : `${days} ${days === 1 ? "day" : "days"}`),
      chart: "Spend at the catalog's prices, by day",
      day: (d) => d.cost_usd,
      format: (value) => usd(value),
      note: (t) =>
        t.unpriced_calls ? (
          <>
            {count(t.unpriced_calls)} {t.unpriced_calls === 1 ? "request has" : "requests have"} no price, so Spend leaves {t.unpriced_calls === 1 ? "it" : "them"} out.{" "}
            <Link to="/configure/models" className="text-ink underline decoration-line-3 underline-offset-2">
              Add prices
            </Link>
          </>
        ) : null,
    },
    {
      id: "latency",
      label: "Latency p95",
      value: (t) => ms(t.p95_latency_ms),
      hint: (t) => `p50 ${ms(t.p50_latency_ms)}`,
      chart: "Average latency, by day",
      day: (d) => d.avg_latency_ms,
      format: (value) => ms(value),
    },
  ];
}

/**
 * Usage's figures for the range: a strip of tiles that are the tabs of one chart below them.
 * A tile shows the range's figure and a line about it; the chart, its figure by day.
 */
export function Figures({ data, capability, days }: { data: UsageSummary | undefined; capability: Capability | ""; days: number }) {
  const id = useId();
  const figures = figuresFor(capability);
  const [selected, setSelected] = useState<Figure["id"]>("requests");
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const current = figures.find((f) => f.id === selected)!;
  const t = data?.totals;

  function move(event: KeyboardEvent, index: number) {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const to = event.key === "Home" ? 0 : event.key === "End" ? figures.length - 1 : (index + step + figures.length) % figures.length;
    if (!step && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    setSelected(figures[to].id);
    tabs.current[to]?.focus();
  }

  return (
    <section className="card overflow-hidden" aria-label="Figures">
      <div role="tablist" aria-label="Figure to chart" className="grid grid-cols-2 border-b border-line lg:grid-cols-4">
        {figures.map((figure, index) => {
          const on = figure.id === selected;
          return (
            <button
              key={figure.id}
              ref={(el) => {
                tabs.current[index] = el;
              }}
              type="button"
              role="tab"
              id={`${id}-${figure.id}`}
              aria-selected={on}
              aria-controls={`${id}-chart`}
              tabIndex={on ? 0 : -1}
              onClick={() => setSelected(figure.id)}
              onKeyDown={(event) => move(event, index)}
              className={cn(
                "relative flex min-w-0 flex-col items-start gap-1 px-4 py-3 text-left outline-none transition-colors duration-150 hover:bg-surface-2 focus-visible:bg-surface-2",
                index % 2 === 1 && "border-l border-line",
                index > 1 && "border-t border-line lg:border-t-0",
                index === 2 && "lg:border-l",
              )}
            >
              <span className={cn("text-xs", on ? "text-ink" : "text-muted")}>{figure.label}</span>
              <Skeleton loading={!t} width="5rem" height={22}>
                <Morph className="stat-value">{t ? figure.value(t) : ""}</Morph>
              </Skeleton>
              <span className="min-h-4 truncate text-xs text-muted">{t ? figure.hint(t, days) : null}</span>
              <span aria-hidden="true" className={cn("absolute inset-x-0 bottom-0 h-0.5 bg-ink transition-opacity duration-200", on ? "opacity-100" : "opacity-0")} />
            </button>
          );
        })}
      </div>
      <div role="tabpanel" id={`${id}-chart`} aria-labelledby={`${id}-${current.id}`} className="px-4 pb-4 pt-3">
        <div className="mb-1 text-xs font-medium text-ink-2">{current.chart}</div>
        {data ? (
          <BarChart
            height={180}
            format={current.format}
            data={data.by_day.map((d) => ({
              key: d.day,
              label: shortDay(d.day),
              value: current.day(d),
              hint: `${current.format(current.day(d))} · ${count(d.calls)} req${d.errors ? ` · ${count(d.errors)} errors` : ""}`,
            }))}
          />
        ) : (
          <ChartSkeleton height="180px" />
        )}
        {t && current.note?.(t) && <p className="mt-3 text-xs text-muted">{current.note(t)}</p>}
      </div>
    </section>
  );
}
