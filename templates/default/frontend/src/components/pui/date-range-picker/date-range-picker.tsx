"use client";

import { useEffect, useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { IconCalendarWeek } from "@tabler/icons-react";
import { Button, type ButtonSize } from "../button/button";
import { DayGrid, type CalendarMessages } from "../lib/day-grid";
import { DatePopup } from "../lib/date-popup";
import { addDays, addMonths, clampDay, dateFormatter, ordered, sameDay, startOfDay } from "../lib/dates";
import { useControllable } from "../lib/use-controllable";
import { useToday } from "../lib/use-today";
import "../lib/pui-foundation.css";
import s from "./date-range-picker.module.css";

export { useToday };
export interface DateRange { start: Date; end: Date }
export interface DateRangePreset { label: string; range: (today: Date) => DateRange }
export interface DateRangePickerProps {
  value?: DateRange | null;
  defaultValue?: DateRange | null;
  onChange?: (range: DateRange) => void;
  label?: string;
  placeholder?: string;
  presets?: readonly DateRangePreset[];
  minDate?: Date;
  maxDate?: Date;
  weekStartsOn?: 0 | 1;
  locale?: string;
  months?: "auto" | 1 | 2;
  boundary?: () => HTMLElement | null;
  /** Defaults to the trigger's parent. Use document.body to escape a transformed, clipping ancestor. */
  container?: HTMLElement | null;
  className?: string;
  size?: ButtonSize;
  disabled?: boolean;
  messages?: Partial<CalendarMessages & { apply: string; cancel: string; endDate: string }>;
}

export const defaultDateRangePresets: DateRangePreset[] = [
  { label: "Today", range: (day) => ordered(day, day) },
  { label: "Yesterday", range: (day) => ordered(addDays(day, -1), addDays(day, -1)) },
  { label: "Last 7 days", range: (day) => ordered(addDays(day, -6), day) },
  { label: "Last 30 days", range: (day) => ordered(addDays(day, -29), day) },
  { label: "This month", range: (day) => ordered(addMonths(day, 0), day) },
  { label: "Last month", range: (day) => ordered(addMonths(day, -1), addDays(addMonths(day, 0), -1)) },
  { label: "This quarter", range: (day) => ordered(addMonths(day, -(day.getMonth() % 3)), day) },
  { label: "Year to date", range: (day) => ordered(addMonths(day, -day.getMonth()), day) },
];

function RangePanel({
  value, minDate, maxDate, locale = "en-US", months = "auto", presets = defaultDateRangePresets,
  limit, weekStartsOn, messages, today, onChange,
}: DateRangePickerProps & { today: Date; limit: HTMLElement | null }) {
  const available = () => Math.min(window.innerWidth, limit?.clientWidth ?? Infinity);
  const [width, setWidth] = useState(available);
  useEffect(() => {
    const update = () => setWidth(available());
    const observer = limit && new ResizeObserver(update);
    if (limit) observer?.observe(limit);
    window.addEventListener("resize", update);
    return () => { observer?.disconnect(); window.removeEventListener("resize", update); };
  }, [limit]);
  const count = months === "auto" ? (width >= 760 ? 2 : 1) : months;
  // Keep the most recent month in view when the available width changes.
  const [lastMonth, setLastMonth] = useState(value?.end ?? today);
  const candidate = addMonths(clampDay(lastMonth, minDate, maxDate), 1 - count);
  const view = minDate && candidate < addMonths(minDate, 0) ? addMonths(minDate, 0) : candidate;
  const [draft, setDraft] = useState(value && ordered(value.start, value.end));
  const [anchor, setAnchor] = useState<Date>();
  const [hover, setHover] = useState<Date>();
  const pending = anchor ? ordered(anchor, anchor) : draft;
  const shown = anchor && hover ? ordered(anchor, hover) : pending;
  const format = dateFormatter(locale, { dateStyle: "medium" });
  const allowed = (range: DateRange) => (!minDate || range.start >= startOfDay(minDate)) && (!maxDate || range.end <= startOfDay(maxDate));

  function pick(day: Date) {
    setHover(undefined);
    if (anchor) {
      setDraft(ordered(anchor, day));
      setAnchor(undefined);
    } else setAnchor(day);
  }
  return (
    <>
      <div className={s.body} data-count={count}>
        {presets.length > 0 && (
          <div className={s.presets}>
            {presets.map((preset) => {
              const { start, end } = preset.range(startOfDay(today));
              const range = ordered(start, end);
              const active = !anchor && sameDay(draft?.start, range.start) && sameDay(draft?.end, range.end);
              return (
                <Button size="sm" variant="ghost" className={s.choice} key={preset.label}
                  aria-pressed={active} disabled={!allowed(range)} onClick={() => {
                    setDraft(range);
                    setHover(undefined);
                    setAnchor(undefined);
                    setLastMonth(range.end);
                  }}>{preset.label}</Button>
              );
            })}
          </div>
        )}
        <div className={s.days}>
          <DayGrid {...{ locale, minDate, maxDate, today, count, weekStartsOn, messages }}
            month={view} onMonthChange={(next) => setLastMonth(addMonths(next, count - 1))}
            selected={shown ?? undefined} onPick={pick}
            onPreview={anchor ? setHover : undefined} />
        </div>
      </div>
      <div className={s.footer}>
        <span role="status">{anchor ? messages?.endDate ?? "Choose an end date" :
          shown && format.formatRange(shown.start, shown.end)}</span>
        <Popover.Close render={<Button size="sm" variant="ghost" />}>{messages?.cancel ?? "Cancel"}</Popover.Close>
        <Button size="sm" disabled={!pending || !allowed(pending)} onClick={() => {
          if (pending && allowed(pending)) onChange?.(pending);
        }}>{messages?.apply ?? "Apply"}</Button>
      </div>
    </>
  );
}

export function DateRangePicker({
  value, defaultValue = null, onChange, className, size, disabled, label = "Date range",
  placeholder = "Select dates", locale = "en-US", ...props
}: DateRangePickerProps) {
  const today = useToday();
  const [limit, setLimit] = useState<HTMLElement | null>(null);
  const [parent, setParent] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useControllable<DateRange | null>(value, defaultValue, (range) => {
    if (range) onChange?.(range);
  });
  const format = dateFormatter(locale, { dateStyle: "medium" });
  const period = selected && ordered(selected.start, selected.end);
  const text = period ? format.formatRange(period.start, period.end) : placeholder;
  return (
    <Popover.Root open={open} onOpenChange={(next, details) => {
      if (next) {
        setParent(details.trigger?.parentElement ?? null);
        setLimit(props.boundary?.() ?? null);
      }
      setOpen(next);
    }}>
      <Popover.Trigger render={
        <Button variant="secondary" size={size} disabled={disabled || !today} data-slot="date-range-picker"
          className={[s.trigger, className].filter(Boolean).join(" ")} aria-label={label + ": " + text}>
          <IconCalendarWeek aria-hidden size="var(--_pui-icon)" /><span>{text}</span>
        </Button>
      } />
      <DatePopup label={label} boundary={limit} container={props.container ?? parent} className={s.popup}>
        {today && <RangePanel {...props} limit={limit} locale={locale} today={today} value={period}
          onChange={(range) => { setSelected(range); setOpen(false); }} />}
      </DatePopup>
    </Popover.Root>
  );
}
