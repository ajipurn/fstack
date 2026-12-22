export function startOfDay(value: Date) {
  const day = new Date(value);
  day.setHours(0, 0, 0, 0);
  return day;
}

export function addDays(value: Date, days: number) {
  const day = startOfDay(value);
  day.setDate(day.getDate() + days);
  return day;
}

/** First day of the target month, matching the public Calendar helper. */
export function addMonths(value: Date, months: number) {
  const day = startOfDay(value);
  day.setMonth(day.getMonth() + months, 1);
  return day;
}

export function sameDay(a?: Date, b?: Date) {
  return !!a && !!b && a.getDate() === b.getDate() && a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear();
}

export function moveMonth(day: Date, months: number) {
  const last = addDays(addMonths(day, months + 1), -1);
  return addDays(addMonths(day, months), Math.min(day.getDate(), last.getDate()) - 1);
}

export function clampDay(value: Date, min?: Date, max?: Date) {
  const day = startOfDay(value);
  if (min && day < startOfDay(min)) return startOfDay(min);
  if (max && day > startOfDay(max)) return startOfDay(max);
  return day;
}

export function ordered(a: Date, b: Date) {
  return a <= b ? { start: startOfDay(a), end: startOfDay(b) } : { start: startOfDay(b), end: startOfDay(a) };
}

export function dateFormatter(locale: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat(locale, { calendar: "gregory", ...options });
}
