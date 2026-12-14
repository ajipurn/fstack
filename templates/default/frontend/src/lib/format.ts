const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const whole = new Intl.NumberFormat("en-US");

export function usd(value: number | null | undefined, opts: { precise?: boolean } = {}): string {
  if (value === null || value === undefined) return "—";
  if (value === 0) return "$0.00";
  const abs = Math.abs(value);
  const digits = opts.precise ? (abs < 0.01 ? 5 : 4) : abs < 0.01 ? 4 : 2;
  return `$${value.toFixed(digits)}`;
}

export function tokens(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return value >= 10_000 ? compact.format(value) : whole.format(value);
}

export function count(value: number): string {
  return whole.format(value);
}

export function ms(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return value >= 1000 ? `${(value / 1000).toFixed(value >= 10_000 ? 0 : 1)}s` : `${Math.round(value)}ms`;
}

export function percent(value: number): string {
  return `${(value * 100).toFixed(value > 0 && value < 0.1 ? 1 : 0)}%`;
}

/** USD per 1M tokens, the unit models.dev publishes. */
export function perMillion(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return `$${value < 1 ? value.toFixed(3).replace(/0+$/, "").replace(/\.$/, ".0") : value.toFixed(2)}`;
}

const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 31_557_600],
  ["month", 2_629_800],
  ["week", 604_800],
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
  ["second", 1],
];

export function ago(iso: string | null | undefined): string {
  if (!iso) return "never";
  const seconds = (new Date(iso).getTime() - Date.now()) / 1000;
  if (Math.abs(seconds) < 10) return "just now";
  const [unit, size] = UNITS.find(([, size]) => Math.abs(seconds) >= size) ?? UNITS[UNITS.length - 1];
  return rtf.format(Math.round(seconds / size), unit);
}

/** The workspace's time zone until the settings say otherwise: Asia/Jakarta, as the server's default. */
export const DEFAULT_TIME_ZONE = "Asia/Jakarta";
let zone = DEFAULT_TIME_ZONE;

/** The zone times show in. `useLook` (src/app/look.ts) keeps it on the workspace's setting. */
export const timeZone = () => zone;
export function setTimeZone(next: string | undefined) {
  zone = next || DEFAULT_TIME_ZONE;
}

/** A moment in the workspace's time zone: "Dec 13, 2026, 8:15 AM". */
export function dateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: zone }).format(new Date(iso));
}

/** The calendar day `now` falls on in the workspace's time zone, as YYYY-MM-DD. */
export function dayIn(now = new Date(), timeZone = zone): string {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone }).format(now);
}

/** A calendar day (YYYY-MM-DD, already the zone's) as "Dec 13". */
export function shortDay(day: string): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
}

/** Seconds as a clock: 0:07, 1:01, 1:02:03. */
export function clock(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "—";
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** A file size: 512 B, 1.2 KB, 3.4 MB. */
export function bytes(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${size} B` : `${size.toFixed(size >= 10 ? 0 : 1)} ${units[unit]}`;
}

type Billed = { input_tokens: number; output_tokens: number; audio_seconds: number; characters: number };

/** What a call was billed for, short: tokens alone as a number (1,500), anything else named
 * (1:01 audio · 4.1K tok, 2,000 chars). */
export function usageOf(call: Billed): string {
  const parts: string[] = [];
  if (call.audio_seconds) parts.push(`${clock(call.audio_seconds)} audio`);
  if (call.characters) parts.push(`${tokens(call.characters)} chars`);
  const total = call.input_tokens + call.output_tokens;
  if (!parts.length) return tokens(total);
  if (total) parts.push(`${tokens(total)} tok`);
  return parts.join(" · ");
}
