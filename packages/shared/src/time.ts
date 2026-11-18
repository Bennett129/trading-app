/** US equity markets run on New York time; these helpers convert without a date library. */
export const MARKET_TZ = "America/New_York";

const partsFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: MARKET_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  weekday: "short",
  hourCycle: "h23",
});

export interface NyParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number; // 0 = Sunday
  /** YYYY-MM-DD in New York. */
  date: string;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function nyParts(at: Date | number): NyParts {
  const parts = partsFmt.formatToParts(typeof at === "number" ? new Date(at) : at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "0";
  const year = Number(get("year"));
  const month = Number(get("month"));
  const day = Number(get("day"));
  return {
    year,
    month,
    day,
    hour: Number(get("hour")),
    minute: Number(get("minute")),
    weekday: WEEKDAYS.indexOf(get("weekday")),
    date: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
  };
}

/** Milliseconds to add to a UTC instant to get New York wall-clock time (negative: UTC-4/-5). */
export function nyOffsetMs(at: Date | number): number {
  const ms = typeof at === "number" ? at : at.getTime();
  const p = nyParts(ms);
  const sec = new Date(ms).getUTCSeconds();
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, sec);
  return wall - (ms - (ms % 1000));
}

/** The UTC instant for a New York wall-clock time, e.g. nyTime("2026-03-09", 9, 30). */
export function nyTime(date: string, hour = 0, minute = 0): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d, hour, minute);
  // Two passes handle the DST switch hours.
  let utc = guess - nyOffsetMs(guess);
  utc = guess - nyOffsetMs(utc);
  return new Date(utc);
}

/** Adds whole days to a YYYY-MM-DD string. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export const isWeekend = (date: string) => {
  const day = new Date(`${date}T12:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
};
