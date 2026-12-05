import { useState, type KeyboardEvent } from "react";
import { Slider, SliderThumb, SliderTrack } from "react-aria-components";
import { cn, Input } from "../../ui";
import type { InstrumentBrief } from "./types";
import { formatPercent, parsePercent, percent, room, setWeight, SLIDER_STEP, TOTAL } from "./weights";

type Props = {
  instruments: Pick<InstrumentBrief, "code" | "name" | "required">[];
  /** Per mille, in the instruments' order; they sum to 1000. */
  values: number[];
  onChange: (values: number[]) => void;
  /** Names the set for screen readers: "Default set", "PLAN's set". */
  label: string;
};

/**
 * A weight set to edit: a slider and a typed percent for each instrument but the last, which
 * takes "the rest" (1000 − the others) and is read-only. A slider moves in whole percents and
 * stops at what the others leave it (the hatched part of its track); a typed value rounds to
 * 0.1%. The set always sums to 100%.
 */
export function WeightBars({ instruments, values, onChange, label }: Props) {
  const last = instruments.length - 1;
  return (
    <div role="group" aria-label={label} className="space-y-2.5">
      {instruments.map((instrument, index) => {
        const value = values[index] ?? 0;
        const name = `${instrument.name} (${instrument.code})`;
        return (
          <div
            key={instrument.code}
            className="grid grid-cols-[minmax(0,1fr)_5.5rem] items-center gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_5.5rem]"
          >
            <div className="col-span-2 min-w-0 sm:col-span-1">
              <div className="truncate text-sm text-ink-2" title={instrument.name}>
                {instrument.name}
              </div>
              <div className="truncate text-2xs text-muted">
                <span className="mono">{instrument.code}</span>
                {!instrument.required && " · optional"}
                {index === last && last > 0 && " · the rest"}
              </div>
            </div>
            {index === last ? (
              <>
                <RestBar value={value} />
                <output aria-label={`${name}: the rest`} className="pr-2 text-right text-sm text-ink-2 tabular-nums">
                  {percent(value)}
                </output>
              </>
            ) : (
              <>
                <WeightSlider value={value} limit={room(values, index)} label={`${name} weight`} onChange={(next) => onChange(setWeight(values, index, next))} />
                <PercentInput value={value} label={`${name} weight, percent`} onCommit={(next) => onChange(setWeight(values, index, next))} />
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

const TRACK = "absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full";
// What the others take: the slider can't go there.
const HATCH = "bg-[repeating-linear-gradient(135deg,var(--line-2)_0_3px,transparent_3px_6px)]";

function WeightSlider({ value, limit, label, onChange }: { value: number; limit: number; label: string; onChange: (perMille: number) => void }) {
  return (
    <Slider
      aria-label={label}
      value={value / 10}
      minValue={0}
      maxValue={TOTAL / 10}
      step={SLIDER_STEP}
      formatOptions={{ style: "unit", unit: "percent", maximumFractionDigits: 1 }}
      onChange={(next) => onChange(Math.round((next as number) * 10))}
      className="min-w-0"
    >
      <SliderTrack className="relative h-6 w-full cursor-pointer touch-none">
        {({ state, isDisabled }) => (
          <>
            <div className={cn(TRACK, "inset-x-0 bg-surface-3 shadow-[inset_0_0_0_1px_var(--line)]")} />
            {limit < TOTAL && <div className={cn(TRACK, HATCH, "right-0 rounded-l-none")} style={{ width: `${(1 - limit / TOTAL) * 100}%` }} />}
            <div className={cn(TRACK, "left-0", isDisabled ? "bg-line-3" : "bg-accent")} style={{ width: `${state.getThumbPercent(0) * 100}%` }} />
            <SliderThumb className="top-1/2 size-4 rounded-full bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.2),inset_0_0_0_1px_var(--line-3)] outline-none transition-[box-shadow] data-[dragging]:shadow-[0_1px_3px_rgb(0_0_0/0.25),inset_0_0_0_1px_var(--line-3)] data-[focus-visible]:ring-2 data-[focus-visible]:ring-accent" />
          </>
        )}
      </SliderTrack>
    </Slider>
  );
}

function RestBar({ value }: { value: number }) {
  return (
    <div className="relative h-6 min-w-0" aria-hidden="true">
      <div className={cn(TRACK, "inset-x-0 bg-surface-3 shadow-[inset_0_0_0_1px_var(--line)]")} />
      <div className={cn(TRACK, "left-0 bg-line-3")} style={{ width: `${(value / TOTAL) * 100}%` }} />
    </div>
  );
}

/** A percent typed to 0.1: it takes effect on Enter or on leaving the field; Escape puts it back. */
function PercentInput({ value, label, onCommit }: { value: number; label: string; onCommit: (perMille: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    if (text === null) return;
    const parsed = parsePercent(text);
    if (parsed !== null) onCommit(parsed);
    setText(null);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commit();
    } else if (event.key === "Escape" && text !== null) {
      event.preventDefault();
      setText(null);
    }
  };
  return (
    <div className="relative">
      <Input
        aria-label={label}
        inputMode="decimal"
        value={text ?? formatPercent(value)}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={onKeyDown}
        className="control-sm pr-6 text-right tabular-nums"
      />
      <span className="pointer-events-none absolute inset-y-0 right-2.5 grid place-items-center text-xs text-muted" aria-hidden="true">
        %
      </span>
    </div>
  );
}

/** Shades for a read-only set's segments, darkest first. */
const SHADES = [0.85, 0.6, 0.4, 0.25, 0.15];

/**
 * A weight set to look at (inherited, so read-only): one bar split per instrument, and each
 * one's percent below it, greyed.
 */
export function WeightSummary({ instruments, values, label }: Omit<Props, "onChange">) {
  const said = instruments.map((instrument, index) => `${instrument.code} ${percent(values[index] ?? 0)}`).join(", ");
  return (
    <div role="img" aria-label={`${label}: ${said}`} className="min-w-0">
      <div className="flex h-1.5 overflow-hidden rounded-full bg-surface-3 shadow-[inset_0_0_0_1px_var(--line)]">
        {instruments.map((instrument, index) =>
          values[index] ? (
            <div
              key={instrument.code}
              className="h-full border-r border-surface bg-muted last:border-r-0"
              style={{ width: `${(values[index] / TOTAL) * 100}%`, opacity: SHADES[index % SHADES.length] }}
            />
          ) : null,
        )}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted">
        {instruments.map((instrument, index) => (
          <span key={instrument.code} className={cn("tabular-nums", !values[index] && "text-faint")}>
            <span className="mono">{instrument.code}</span> {percent(values[index] ?? 0)}
          </span>
        ))}
      </div>
    </div>
  );
}
