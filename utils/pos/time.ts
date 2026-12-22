/**
 * Days of the POS are the branch's days, not the server's (Railway runs in UTC). A report "for
 * 2026-12-14" covers local midnight to local midnight in the branch's time zone.
 */

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isDayString(value: unknown): value is string {
  return typeof value === "string" && DAY_RE.test(value);
}

/** Offset of `timeZone` at `instant`, in minutes (Mexico City in winter: -360). */
function offsetMinutes(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - instant.getTime()) / 60_000);
}

/** The UTC instant of local midnight that starts `day` (YYYY-MM-DD) in `timeZone`. */
export function localDayStart(day: string, timeZone: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  const guess = new Date(Date.UTC(y, m - 1, d));
  // Two passes handle a DST change between the guess and the real instant.
  let instant = new Date(guess.getTime() - offsetMinutes(guess, timeZone) * 60_000);
  instant = new Date(guess.getTime() - offsetMinutes(instant, timeZone) * 60_000);
  return instant;
}

export function shiftDayString(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** [start, end) in UTC for the local days `from`..`to` (both included). */
export function localDayRange(from: string, to: string, timeZone: string): { gte: Date; lt: Date } {
  return { gte: localDayStart(from, timeZone), lt: localDayStart(shiftDayString(to, 1), timeZone) };
}

/** Today in `timeZone`, as YYYY-MM-DD. */
export function localToday(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}
