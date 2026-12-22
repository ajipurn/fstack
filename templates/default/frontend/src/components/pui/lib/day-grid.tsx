"use client";

import { isRTL } from "@ui-sdk/core";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { IconChevronLeft, IconChevronRight } from "@tabler/icons-react";
import { Button, IconButton } from "../button/button";
import { addDays, addMonths, clampDay, dateFormatter, moveMonth, sameDay, startOfDay } from "./dates";
import { motionTokens } from "./motion-tokens";
import { useReducedMotion } from "./use-reduced-motion";
import s from "./day-grid.module.css";

export interface DayOptions {
  locale?: string;
  weekStartsOn?: 0 | 1;
  minDate?: Date;
  maxDate?: Date;
  disabledDates?: (day: Date) => boolean;
  messages?: Partial<CalendarMessages>;
}

export interface CalendarMessages {
  previousMonth: string;
  nextMonth: string;
  today: string;
  chooseMonth: string;
  chooseYear: string;
  previousYear: string;
  nextYear: string;
  previousDecade: string;
  nextDecade: string;
}

const defaultMessages: CalendarMessages = {
  previousMonth: "Previous month", nextMonth: "Next month", today: "Today",
  chooseMonth: "Choose month", chooseYear: "Choose year",
  previousYear: "Previous year", nextYear: "Next year",
  previousDecade: "Previous decade", nextDecade: "Next decade",
};

/** A zoomed view picks one unit of `span` months. `at` is the focused unit, counted from year 0. */
interface Zoom { view: keyof typeof zooms; at: number; panel: number }
const zooms = {
  months: {
    span: 1, step: 12, pad: 0, choose: "chooseMonth", previous: "previousYear", next: "nextYear",
    part: { month: "long" }, name: { month: "long", year: "numeric" },
  },
  // A decade page shows the year on each side of it, like a month shows neighbouring days.
  years: {
    span: 12, step: 10, pad: 1, choose: "chooseYear", previous: "previousDecade", next: "nextDecade",
    part: { year: "numeric" }, name: { year: "numeric" },
  },
} satisfies Record<string, {
  span: number; step: number; pad: number; choose: keyof CalendarMessages;
  previous: keyof CalendarMessages; next: keyof CalendarMessages;
  part: Intl.DateTimeFormatOptions; name: Intl.DateTimeFormatOptions;
}>;
const monthIndex = (day: Date) => day.getFullYear() * 12 + day.getMonth();
const unitOf = (view: Zoom["view"], day: Date) => Math.floor(monthIndex(day) / zooms[view].span);

interface GridProps extends DayOptions {
  month: Date;
  today?: Date;
  count?: 1 | 2;
  showToday?: boolean;
  selected?: { start: Date; end: Date };
  onPick: (day: Date) => void;
  onMonthChange: (month: Date) => void;
  onPreview?: (day?: Date) => void;
}

export function DayGrid({
  month, count = 1, locale = "en-US", weekStartsOn = 0, today, minDate, maxDate, disabledDates,
  selected, onPick, onMonthChange, showToday, onPreview, messages,
}: GridProps) {
  const grid = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  const [cursor, setCursor] = useState<Date>();
  const [zoom, setZoom] = useState<Zoom>();
  const first = addMonths(month, 0);
  const reduced = useReducedMotion();
  const text = { ...defaultMessages, ...messages };
  const unit = zoom && zooms[zoom.view];
  const unitStart = (value: number) => addMonths(first, value * (unit?.span ?? 1) - monthIndex(first));
  const core = zoom && unit ? Math.floor(zoom.at / unit.step) * unit.step : 0;
  const view = zoom?.view ?? "days";
  const page = zoom ? core : +first;
  const previous = useRef({ view, page });
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = { view, page };
    const root = grid.current;
    if (!root || reduced || !root.animate) return;
    const [titles, body] = [s.titles, s.months].map((part) => root.querySelector("." + part));
    // Zooming out to months or years grows the coarser view into place; picking one settles back into days.
    if (last.view !== view) {
      const zoom = body?.animate([{ opacity: 0, scale: view === "days" ? .96 : 1.04 }, { opacity: 1, scale: 1 }], {
        duration: 1000 * motionTokens.spring.morph.visualDuration,
        easing: `cubic-bezier(${motionTokens.ease.enter})`,
      });
      return () => zoom?.cancel();
    }
    const step = Math.sign(page - last.page);
    if (!step) return;
    // Keep a single live grid so keyboard focus never lands in an outgoing month.
    const direction = root.matches(":dir(rtl)") ? -step : step;
    const slides = [titles, body].map((part, index) =>
      part?.animate([
        { opacity: .28, translate: direction * (index ? 5 : 3) + "% 0" },
        { opacity: 1, translate: "0 0" },
      ], {
        duration: 1000 * (index ? motionTokens.spring.smooth : motionTokens.spring.morph).visualDuration,
        easing: `cubic-bezier(${motionTokens.ease.enter})`,
      }));
    return () => slides.forEach((slide) => slide?.cancel());
  }, [view, page, reduced]);
  const after = addMonths(first, count);
  const inside = (day?: Date) => day && day >= first && day < after;
  const preferred = [cursor, selected?.start, selected?.end, today].find(inside) ?? first;
  const bounded = clampDay(preferred, minDate, maxDate);
  const stop = inside(bounded) ? bounded : first;
  const min = minDate && startOfDay(minDate);
  const max = maxDate && startOfDay(maxDate);
  const unavailable = (day: Date) => !!((min && day < min) || (max && day > max) || disabledDates?.(day));
  const title = dateFormatter(locale, { month: "long", year: "numeric" });
  const short = dateFormatter(locale, { weekday: "short" });
  const long = dateFormatter(locale, { weekday: "long" });
  const label = dateFormatter(locale, { dateStyle: "full" });
  const number = dateFormatter(locale, { day: "numeric" });
  const year = dateFormatter(locale, { year: "numeric" });
  const months = Array.from({ length: count }, (_, index) => addMonths(first, index));
  const parts = title.formatToParts(first).map((part) => part.type);
  const order: Zoom["view"][] = parts.indexOf("year") < parts.indexOf("month") ? ["years", "months"] : ["months", "years"];
  // A zoomed page has 12 cells: months in rows of three, or wider rows beside a second month.
  const columns = count === 1 ? 3 : 4;
  const shown = zoom && unit ? {
    start: unitStart(core), end: unitStart(core + unit.step), previous: text[unit.previous], next: text[unit.next],
    label: year.formatRange(unitStart(core), unitStart(core + unit.step - 1)),
  } : { start: first, end: after, previous: text.previousMonth, next: text.nextMonth };

  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    grid.current?.querySelector<HTMLButtonElement>(`.${s.months} [tabindex="0"]`)?.focus();
  });

  function navigate(event: KeyboardEvent<HTMLButtonElement>, day: Date) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const direction = isRTL(event.currentTarget) ? -1 : 1;
    const offset = (day.getDay() - weekStartsOn + 7) % 7;
    const step: Record<string, number> = {
      ArrowLeft: -direction, ArrowRight: direction, ArrowUp: -7, ArrowDown: 7, Home: -offset, End: 6 - offset,
    };
    let next: Date;
    if (Object.hasOwn(step, event.key)) next = addDays(day, step[event.key]);
    else if (event.key === "PageUp" || event.key === "PageDown") {
      next = moveMonth(day, (event.shiftKey ? 12 : 1) * (event.key === "PageUp" ? -1 : 1));
    } else return;
    event.preventDefault();
    next = clampDay(next, min, max);
    if (sameDay(next, day)) return;
    if (!inside(next)) onMonthChange(addMonths(next, next < first ? 0 : 1 - count));
    refocus.current = true;
    setCursor(next);
    onPreview?.(unavailable(next) ? undefined : next);
  }

  function browse(delta: number) {
    setCursor(moveMonth(stop, delta));
    onMonthChange(addMonths(first, delta));
    onPreview?.();
  }

  /** Moves the zoomed focus to unit `at`, kept within the available dates. */
  function zoomTo(view: Zoom["view"], at: number, panel: number) {
    const lowest = min ? unitOf(view, min) : -Infinity;
    const highest = max ? unitOf(view, max) : Infinity;
    refocus.current = true;
    setZoom({ view, panel, at: Math.min(Math.max(at, lowest), highest) });
  }

  function leave() {
    refocus.current = true;
    setZoom(undefined);
  }

  function choose(value: number) {
    if (!zoom || !unit) return;
    // A year keeps the month in view; the result is clamped into the available months.
    const target = addMonths(first, value * unit.span + monthIndex(months[zoom.panel]) % unit.span - monthIndex(first));
    leave();
    browse(monthIndex(clampDay(target, min, max)) - zoom.panel - monthIndex(first));
  }

  function step(event: KeyboardEvent<HTMLButtonElement>) {
    if (!zoom || !unit || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Escape") {
      // Back to the days without closing a surrounding popup.
      event.preventDefault();
      event.stopPropagation();
      leave();
      return;
    }
    const direction = isRTL(event.currentTarget) ? -1 : 1;
    const moves: Record<string, number> = {
      ArrowLeft: -direction, ArrowRight: direction, ArrowUp: -columns, ArrowDown: columns,
      PageUp: -unit.step, PageDown: unit.step,
    };
    if (!Object.hasOwn(moves, event.key)) return;
    event.preventDefault();
    zoomTo(zoom.view, zoom.at + moves[event.key], zoom.panel);
  }

  function pickGrid(zoom: Zoom, unit: (typeof zooms)[Zoom["view"]]) {
    const cell = dateFormatter(locale, unit.part);
    const name = dateFormatter(locale, unit.name);
    const values = Array.from({ length: unit.step + 2 * unit.pad }, (_, index) => core - unit.pad + index);
    const chosen = unitOf(zoom.view, months[zoom.panel]);
    return (
      <table role="grid" aria-label={shown.label}
        className={`${s.month} ${s.picks}`} data-columns={columns}>
        <tbody>
          {Array.from({ length: values.length / columns }, (_, row) => (
            <tr key={row}>
              {values.slice(row * columns, (row + 1) * columns).map((value) => {
                const start = unitStart(value);
                const disabled = !!((min && addMonths(start, unit.span) <= min) || (max && start > max));
                const active = value === chosen;
                return (
                  <td key={value} aria-selected={active} data-start={active || undefined} data-end={active || undefined}>
                    <button type="button" data-slot={zoom.view === "months" ? "month" : "year"} className={s.day}
                      data-outside={value < core || value >= core + unit.step || undefined}
                      aria-label={name.format(start)} aria-disabled={disabled || undefined}
                      aria-current={today && value === unitOf(zoom.view, today) ? "date" : undefined}
                      tabIndex={value === zoom.at ? 0 : -1} onKeyDown={step}
                      onClick={() => { if (!disabled) choose(value); }}>
                      {cell.format(start)}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  return (
    <div ref={grid} className={s.grid} data-slot="day-grid">
      <div className={s.nav}>
        <IconButton variant="ghost" size="sm" aria-label={shown.previous} disabled={!!min && shown.start <= min}
          onClick={() => zoom && unit ? zoomTo(zoom.view, zoom.at - unit.step, zoom.panel) : browse(-1)}>
          <IconChevronLeft aria-hidden="true" size="var(--_pui-icon)" />
        </IconButton>
        <div aria-live="polite" className={s.titles}>
          {zoom ? <span>{shown.label}</span>
            : months.map((date, panel) => (
              <span key={+date}>
                {order.map((view) => {
                  const part = dateFormatter(locale, zooms[view].part).format(date);
                  return (
                    <button type="button" key={view} className={s.part} aria-label={`${text[zooms[view].choose]}: ${part}`}
                      onClick={() => { onPreview?.(); zoomTo(view, unitOf(view, date), panel); }}>
                      {part}
                    </button>
                  );
                })}
              </span>
            ))}
        </div>
        {showToday && count === 1 && (
          <Button variant="ghost" size="sm" disabled={!today || unavailable(today)}
            onClick={() => {
              if (!today) return;
              setZoom(undefined);
              if (!inside(today)) onMonthChange(addMonths(today, 0));
              setCursor(today);
              onPick(today);
            }}>{text.today}</Button>
        )}
        <IconButton variant="ghost" size="sm" aria-label={shown.next} disabled={!!max && shown.end > max}
          onClick={() => zoom && unit ? zoomTo(zoom.view, zoom.at + unit.step, zoom.panel) : browse(1)}>
          <IconChevronRight aria-hidden="true" size="var(--_pui-icon)" />
        </IconButton>
      </div>
      <div className={s.months} onPointerLeave={() => onPreview?.()}>
        {zoom && unit ? pickGrid(zoom, unit) : months.map((date) => {
          const offset = (date.getDay() - weekStartsOn + 7) % 7;
          const last = addDays(addMonths(date, 1), -1).getDate();
          const columns = Array.from({ length: 7 }, (_, index) => index);
          return (
            <table role="grid" aria-label={title.format(date)} key={+date} className={s.month}>
              <thead><tr>{columns.map((i) => {
                const weekday = addDays(date, i - offset);
                return <th scope="col" key={i} aria-label={long.format(weekday)}>{short.format(weekday)}</th>;
              })}</tr></thead>
              <tbody>
                {Array.from({ length: 6 }, (_, week) => (
                  <tr key={week}>
                    {columns.map((col) => {
                      const index = week * 7 + col - offset;
                      if (index < 0 || index >= last) return <td key={col} />;
                      const day = addDays(date, index);
                      const disabled = unavailable(day);
                      const active = !!selected && day >= selected.start && day <= selected.end;
                      const start = sameDay(day, selected?.start);
                      const end = sameDay(day, selected?.end);
                      return (
                        <td key={col} aria-selected={active} data-start={start || undefined} data-end={end || undefined}>
                          <button type="button" data-day={+day} data-slot="day" className={s.day}
                            aria-label={label.format(day)} aria-disabled={disabled || undefined}
                            aria-current={sameDay(day, today) ? "date" : undefined}
                            tabIndex={sameDay(stop, day) ? 0 : -1}
                            onKeyDown={(event) => navigate(event, day)}
                            onPointerEnter={() => onPreview?.(disabled ? undefined : day)}
                            onClick={() => { if (!disabled) { setCursor(day); onPick(day); } }}>
                            {number.format(day)}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          );
        })}
      </div>
    </div>
  );
}
