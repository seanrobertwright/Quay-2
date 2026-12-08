/**
 * The app's dates and times: moments, as epoch milliseconds, as they are shown, and the readers of
 * date texts. A text with no zone is read as the digits it has, never in this machine's time zone.
 */

/** Local wall-clock time on a 24-hour clock, e.g. "14:06:11". */
export function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
}

/** Local wall-clock time to the minute, in the locale's own clock, e.g. "2:14 PM". */
export function formatShortClock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** Local date and time, e.g. "10/18/2026, 2:06:11 PM". */
export function formatDateTime(ms: number): string {
  return new Date(ms).toLocaleString();
}

/** Elapsed time as "850ms", "12s", "4m 03s", "1h 39m" or "2d 3h". */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min < 60) return `${min}m ${String(sec).padStart(2, "0")}s`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours}h ${String(min % 60).padStart(2, "0")}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/** A duration as its largest whole unit: "0m", "5m", "3h", "2d"; less than none reads as "0m". */
export function formatLargestUnit(ms: number): string {
  const min = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 60_000)) : 0;
  if (min < 60) return `${min}m`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** A clock that has run for a time, e.g. "04:12" or "1:04:12"; less than none reads as none. */
export function formatRunClock(ms: number): string {
  const totalSec = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
  const hours = Math.floor(totalSec / 3600);
  const minSec = `${String(Math.floor(totalSec / 60) % 60).padStart(2, "0")}:${String(totalSec % 60).padStart(2, "0")}`;
  return hours > 0 ? `${hours}:${minSec}` : minSec;
}

/** "just now", "12s ago", "5m ago", "3h ago", "2d ago"; future times read as "just now". */
export function formatRelative(ms: number, now: number = Date.now()): string {
  const diff = now - ms;
  if (!Number.isFinite(diff) || diff < 5_000) return "just now";
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hours = Math.floor(min / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

const JUST_NOW = "just now";

/** How long something has waited since `ms`, as "just now", "12 min", "1 h 39 min" or "2 d 3 h"; a future start reads as "just now". */
export function formatTimeWaited(ms: number, now: number = Date.now()): string {
  const min = Math.floor((now - ms) / 60_000);
  if (!Number.isFinite(min) || min < 1) return JUST_NOW;
  if (min < 60) return `${min} min`;
  const hours = Math.floor(min / 60);
  const [whole, rest] = hours < 24 ? [`${hours} h`, min % 60] : [`${Math.floor(hours / 24)} d`, hours % 24];
  return rest === 0 ? whole : `${whole} ${rest} ${hours < 24 ? "min" : "h"}`;
}

/** How long ago something was, in the same words: "just now", "12 min ago", "1 h 39 min ago"; a future time reads as "just now". */
export function formatTimeAgo(ms: number, now: number = Date.now()): string {
  const waited = formatTimeWaited(ms, now);
  return waited === JUST_NOW ? waited : `${waited} ago`;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** A UTC day in milliseconds: every UTC day is this long, as UTC has no clock change and the epoch counts no leap second. */
export const DAY_MS = 86_400_000;

/** A local calendar date, e.g. "2026-10-21". */
export function formatDateStamp(ms: number): string {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** A UTC calendar date, e.g. "2026-10-21", the same on every machine. */
export function formatUtcDateStamp(ms: number): string {
  const date = new Date(ms);
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

/**
 * The UTC midnight of the calendar date written "YYYY-MM-DD", in milliseconds since the epoch. Null
 * for any other text, an impossible date such as "2026-02-30" and the year 0.
 */
function utcDay(text: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  // `setUTCFullYear`, because `Date.UTC` reads years 0 to 99 as 1900 to 1999.
  const ms = new Date(0).setUTCFullYear(year, month - 1, day);
  const back = new Date(ms);
  return year > 0 && back.getUTCMonth() === month - 1 && back.getUTCDate() === day ? ms : null;
}

/**
 * Whether text is a calendar date written "YYYY-MM-DD", such as "2026-10-21". The digits are read
 * as they are, with no time zone; "2026-02-30" is not a date, nor is any in the year 0.
 */
export const isDateStamp = (text: string): boolean => utcDay(text) !== null;

/**
 * The UTC midnight of a calendar date written "YYYY-MM-DD", in milliseconds since the epoch. Null
 * for any other text, as `isDateStamp` reads it.
 */
export const parseDateStamp = (text: string): number | null => utcDay(text);

/** An ISO 8601 week: its name, such as "2026-W49", and the date of the Monday it starts on, such as "2026-11-30". */
export interface IsoWeek {
  week: string;
  start: string;
}

/** The ISO 8601 week a moment falls in, in UTC, the same on every machine. */
export function isoWeekOf(ms: number): IsoWeek {
  const day = Math.floor(ms / DAY_MS);
  // The epoch's day was a Thursday, the fourth day of an ISO week
  const monday = day - (((day + 3) % 7) + 7) % 7;
  const thursday = new Date((monday + 3) * DAY_MS);
  const year = thursday.getUTCFullYear();
  // A week is its Thursday's year's, and numbered by how many Thursdays of that year came before
  const newYear = new Date(0).setUTCFullYear(year, 0, 1) / DAY_MS;
  const week = Math.floor((monday + 3 - newYear) / 7) + 1;
  return { week: `${String(year).padStart(4, "0")}-W${pad2(week)}`, start: formatUtcDateStamp(monday * DAY_MS) };
}

/** The digits of an ISO 8601 text, as they are written. */
export interface IsoDigits {
  /** "YYYY-MM-DD", or null where the text is a time alone. */
  date: string | null;
  /** "HH:MM", or null where the text is a date alone. */
  time: string | null;
  /** The zone the time is written in: "Z", an offset such as "+02:00", or empty for none. */
  zone: string;
}

/**
 * The digits of an ISO 8601 date, time, or date and time, as they are written: nothing is read in
 * another time zone. Seconds are left out. Null for any other text, including an impossible date or time.
 */
export function isoDigits(text: string): IsoDigits | null {
  const match = /^(\d{4}-\d{2}-\d{2})?(?:([T ]?)(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:(Z)|([+-]\d{2}):?(\d{2}))?)?$/.exec(text);
  if (!match) return null;
  const [, date, between, hour, minute, second, utc, zoneHour, zoneMinute] = match;
  const hasDate = date !== undefined;
  const hasTime = hour !== undefined;
  // What is between a date and a time is between nothing else
  if ((!hasDate && !hasTime) || (hasTime && hasDate !== (between !== ""))) return null;
  if (hasDate && !isDateStamp(date)) return null;
  if (hasTime && (Number(hour) > 23 || Number(minute) > 59 || Number(second ?? 0) > 59)) return null;
  if (zoneHour !== undefined && (Math.abs(Number(zoneHour)) > 23 || Number(zoneMinute) > 59)) return null;
  return {
    date: date ?? null,
    time: hasTime ? `${hour}:${minute}` : null,
    zone: utc ?? (zoneHour === undefined ? "" : `${zoneHour}:${zoneMinute}`),
  };
}

/**
 * Whole calendar days from one "YYYY-MM-DD" date to another, negative when `to` comes first. The
 * digits are read as they are, with no time zone. Throws when either is not such a date.
 */
export function daysBetweenDateStamps(from: string, to: string): number {
  const dayNumber = (text: string) => {
    const ms = utcDay(text);
    if (ms === null) throw new Error(`${JSON.stringify(text)} is not a date written YYYY-MM-DD`);
    return ms / DAY_MS;
  };
  return dayNumber(to) - dayNumber(from);
}

/**
 * The moment a UTC timestamp written "YYYY-MM-DDTHH:MM:SS", with optional fractional seconds and
 * a closing "Z", names, in milliseconds since the epoch, such as Claude Code writes in its
 * transcripts. Null for any other text, including a timestamp with no zone or an impossible date.
 */
export function parseUtcTimestamp(text: string): number | null {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/.exec(text);
  const midnight = match && utcDay(match[1]);
  if (!match || midnight === null) return null;
  const [hours, minutes, seconds] = match.slice(2, 5).map(Number);
  if (hours > 23 || minutes > 59 || seconds > 59) return null;
  const ms = Number((match[5] ?? "0").padEnd(3, "0").slice(0, 3));
  return midnight + ((hours * 60 + minutes) * 60 + seconds) * 1000 + ms;
}

/** A wall-clock date and time to the minute, as numbers: `month` runs 1 to 12. */
export interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

const inRange = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;

/**
 * The moment, in milliseconds since the epoch, that a wall-clock time names in this
 * machine's time zone, built from its numeric parts with no string parsed. Null when the
 * parts are out of range, name no day (February 30), or name a time the zone skips, as
 * when clocks go forward. A time the zone repeats, as when clocks go back, is the earlier.
 */
export function epochMsFromLocalParts(parts: LocalDateTimeParts): number | null {
  const { year, month, day, hour, minute } = parts;
  if (!inRange(year, 1, 9999) || !inRange(month, 1, 12) || !inRange(day, 1, 31)) return null;
  if (!inRange(hour, 0, 23) || !inRange(minute, 0, 59)) return null;
  // `setFullYear`, because the constructor reads years 0 to 99 as 1900 to 1999.
  const date = new Date(2000, 0, 1, 0, 0, 0, 0);
  date.setFullYear(year, month - 1, day);
  date.setHours(hour, minute, 0, 0);
  const back = localPartsOf(date.getTime());
  const same = back.year === year && back.month === month && back.day === day && back.hour === hour && back.minute === minute;
  return same ? date.getTime() : null;
}

/** The wall-clock parts of a moment in this machine's time zone, to the minute. */
export function localPartsOf(ms: number): LocalDateTimeParts {
  const d = new Date(ms);
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes() };
}

/**
 * The wall-clock parts in a number that counts a wall-clock time's digits as if they were
 * UTC, as a `datetime-local` input's `valueAsNumber` does.
 */
export function wallClockPartsOf(ms: number): LocalDateTimeParts {
  const d = new Date(ms);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
  };
}

const pad = (n: number, width: number) => String(n).padStart(width, "0");

/** A moment as a `datetime-local` input's value in this machine's zone, e.g. "2026-10-21T14:06". */
export function formatLocalDateTimeInput(ms: number): string {
  const p = localPartsOf(ms);
  return `${pad(p.year, 4)}-${pad(p.month, 2)}-${pad(p.day, 2)}T${pad(p.hour, 2)}:${pad(p.minute, 2)}`;
}

/** A moment in UTC to the minute, the same on every machine, e.g. "2026-10-21 19:03 UTC". */
export function formatUtcDateTime(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)} ${pad(d.getUTCHours(), 2)}:${pad(
    d.getUTCMinutes(),
    2
  )} UTC`;
}

/** This machine's time zone as the system names it, such as "Europe/London". */
export function localTimeZoneName(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "local time";
}

/** A moment as a UTC timestamp to the second, e.g. "2026-10-21T19:03:04Z", as GitHub's `since` filters take it. */
export function formatUtcTimestamp(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1, 2)}-${pad(d.getUTCDate(), 2)}T${pad(d.getUTCHours(), 2)}:${pad(
    d.getUTCMinutes(),
    2
  )}:${pad(d.getUTCSeconds(), 2)}Z`;
}

/** The moment this machine's local day holding `ms` began: its local midnight. */
export function startOfLocalDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
