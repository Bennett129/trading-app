/**
 * NYSE trading calendar, computed from the exchange's published rules so it works offline and for
 * any year: full-day holidays (with weekend observance), 13:00 ET early closes, and a short list of
 * one-off closures. When Alpaca is connected its calendar is the source of truth for the live
 * market status; this module covers everything else (sample data, order expiry, daily jobs, UI).
 */
import { addDays, isWeekend } from "./time";

export interface SessionHours {
  /** Regular-session open and close, New York wall clock. */
  open: { hour: number; minute: number };
  close: { hour: number; minute: number };
  /** Extended hours end (20:00 normally, 17:00 on early-close days). */
  postEnd: { hour: number; minute: number };
  early: boolean;
}

/** Unscheduled closures the rules can't predict (national days of mourning and the like). */
const ONE_OFF_CLOSURES: Record<string, string> = {
  "2018-12-05": "Day of mourning (George H. W. Bush)",
  "2025-01-09": "Day of mourning (Jimmy Carter)",
};

const iso = (y: number, m: number, d: number) =>
  `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const dow = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();

/** The n-th given weekday (0 = Sunday) of a month; n = -1 for the last one. */
function nthWeekday(y: number, m: number, weekday: number, n: number): string {
  if (n > 0) {
    const first = dow(iso(y, m, 1));
    return iso(y, m, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7);
  }
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const last = dow(iso(y, m, lastDay));
  return iso(y, m, lastDay - ((last - weekday + 7) % 7));
}

/** Gregorian Easter Sunday (anonymous Gregorian algorithm). */
function easter(y: number): string {
  const a = y % 19;
  const b = Math.floor(y / 100);
  const c = y % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(y, month, day);
}

/** Saturday holidays move to Friday, Sunday ones to Monday. */
function observed(date: string): string {
  const w = dow(date);
  if (w === 6) return addDays(date, -1);
  if (w === 0) return addDays(date, 1);
  return date;
}

interface YearCalendar {
  holidays: Map<string, string>;
  early: Map<string, string>;
}

const cache = new Map<number, YearCalendar>();

function yearCalendar(y: number): YearCalendar {
  const hit = cache.get(y);
  if (hit) return hit;
  const holidays = new Map<string, string>();
  const early = new Map<string, string>();

  // New Year's Day: a Saturday New Year is not observed on the Friday before (NYSE rule).
  const ny = iso(y, 1, 1);
  if (dow(ny) !== 6) holidays.set(observed(ny), "New Year's Day");
  holidays.set(nthWeekday(y, 1, 1, 3), "Martin Luther King Jr. Day");
  holidays.set(nthWeekday(y, 2, 1, 3), "Washington's Birthday");
  holidays.set(addDays(easter(y), -2), "Good Friday");
  holidays.set(nthWeekday(y, 5, 1, -1), "Memorial Day");
  if (y >= 2022) holidays.set(observed(iso(y, 6, 19)), "Juneteenth");
  holidays.set(observed(iso(y, 7, 4)), "Independence Day");
  holidays.set(nthWeekday(y, 9, 1, 1), "Labor Day");
  const thanksgiving = nthWeekday(y, 11, 4, 4);
  holidays.set(thanksgiving, "Thanksgiving Day");
  holidays.set(observed(iso(y, 12, 25)), "Christmas Day");
  for (const [d, name] of Object.entries(ONE_OFF_CLOSURES)) {
    if (d.startsWith(`${y}-`)) holidays.set(d, name);
  }

  // Early closes (13:00 ET): the day before Independence Day, the day after Thanksgiving and
  // Christmas Eve, each only when it is a regular weekday session.
  const addEarly = (d: string, name: string) => {
    if (!isWeekend(d) && !holidays.has(d)) early.set(d, name);
  };
  if (dow(iso(y, 7, 4)) >= 2 && dow(iso(y, 7, 4)) <= 5)
    addEarly(iso(y, 7, 3), "Independence Day eve");
  addEarly(addDays(thanksgiving, 1), "Day after Thanksgiving");
  addEarly(iso(y, 12, 24), "Christmas Eve");

  const cal = { holidays, early };
  cache.set(y, cal);
  return cal;
}

const yearOf = (date: string) => Number(date.slice(0, 4));

/** The holiday's name when the exchange is closed all day on a weekday, else null. */
export function marketHoliday(date: string): string | null {
  return yearCalendar(yearOf(date)).holidays.get(date) ?? null;
}

/** The reason for a 13:00 ET early close, else null. */
export function earlyClose(date: string): string | null {
  return yearCalendar(yearOf(date)).early.get(date) ?? null;
}

/** True when the exchange holds a regular session that day. */
export function isTradingDay(date: string): boolean {
  return !isWeekend(date) && marketHoliday(date) === null;
}

/** Session times for a trading day, or null when the market is closed all day. */
export function sessionHours(date: string): SessionHours | null {
  if (!isTradingDay(date)) return null;
  const early = earlyClose(date) !== null;
  return {
    open: { hour: 9, minute: 30 },
    close: early ? { hour: 13, minute: 0 } : { hour: 16, minute: 0 },
    postEnd: early ? { hour: 17, minute: 0 } : { hour: 20, minute: 0 },
    early,
  };
}

/** The first trading day strictly after `date`. */
export function nextTradingDay(date: string): string {
  let d = addDays(date, 1);
  while (!isTradingDay(d)) d = addDays(d, 1);
  return d;
}

/** The last trading day strictly before `date`. */
export function previousTradingDay(date: string): string {
  let d = addDays(date, -1);
  while (!isTradingDay(d)) d = addDays(d, -1);
  return d;
}
