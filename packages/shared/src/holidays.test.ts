import { describe, expect, it } from "vitest";
import {
  earlyClose,
  isTradingDay,
  marketHoliday,
  nextTradingDay,
  previousTradingDay,
  sessionHours,
} from "./holidays";
import { approximateUsSession } from "./market";

// Published NYSE holiday schedules.
const NYSE: Record<number, string[]> = {
  2024: [
    "2024-01-01",
    "2024-01-15",
    "2024-02-19",
    "2024-03-29",
    "2024-05-27",
    "2024-06-19",
    "2024-07-04",
    "2024-09-02",
    "2024-11-28",
    "2024-12-25",
  ],
  2025: [
    "2025-01-01",
    "2025-01-09",
    "2025-01-20",
    "2025-02-17",
    "2025-04-18",
    "2025-05-26",
    "2025-06-19",
    "2025-07-04",
    "2025-09-01",
    "2025-11-27",
    "2025-12-25",
  ],
  2026: [
    "2026-01-01",
    "2026-01-19",
    "2026-02-16",
    "2026-04-03",
    "2026-05-25",
    "2026-06-19",
    "2026-07-03",
    "2026-09-07",
    "2026-11-26",
    "2026-12-25",
  ],
  2027: [
    "2027-01-01",
    "2027-01-18",
    "2027-02-15",
    "2027-03-26",
    "2027-05-31",
    "2027-06-18",
    "2027-07-05",
    "2027-09-06",
    "2027-11-25",
    "2027-12-24",
  ],
};

function allDates(year: number) {
  const out: string[] = [];
  for (let t = Date.UTC(year, 0, 1); t < Date.UTC(year + 1, 0, 1); t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

describe("NYSE holidays", () => {
  it.each(Object.keys(NYSE).map(Number))("matches the published %i schedule", (year) => {
    const found = allDates(year).filter((d) => marketHoliday(d) !== null);
    expect(found).toEqual(NYSE[year]);
  });

  it("does not observe a Saturday New Year on the Friday before", () => {
    expect(marketHoliday("2021-12-31")).toBeNull(); // 2022-01-01 was a Saturday
    expect(isTradingDay("2021-12-31")).toBe(true);
  });

  it("knows the early closes", () => {
    expect(earlyClose("2026-11-27")).toBe("Day after Thanksgiving");
    expect(earlyClose("2026-12-24")).toBe("Christmas Eve");
    expect(earlyClose("2025-07-03")).toBe("Independence Day eve");
    expect(earlyClose("2026-07-02")).toBeNull(); // July 3 is the observed holiday that year
    expect(earlyClose("2027-12-23")).toBeNull(); // Christmas observed on the 24th
    expect(sessionHours("2026-11-27")).toMatchObject({
      close: { hour: 13, minute: 0 },
      early: true,
    });
    expect(sessionHours("2026-11-26")).toBeNull();
  });

  it("steps over weekends and holidays", () => {
    expect(nextTradingDay("2026-11-25")).toBe("2026-11-27");
    expect(nextTradingDay("2026-04-02")).toBe("2026-04-06"); // Good Friday + weekend
    expect(previousTradingDay("2026-01-20")).toBe("2026-01-16"); // MLK Monday
  });

  it("feeds the fallback session estimate", () => {
    expect(approximateUsSession(new Date("2026-11-26T15:00:00Z"))).toBe("closed"); // Thanksgiving
    expect(approximateUsSession(new Date("2026-11-27T17:30:00Z"))).toBe("open"); // 12:30 ET
    expect(approximateUsSession(new Date("2026-11-27T18:30:00Z"))).toBe("post"); // 13:30 ET
    expect(approximateUsSession(new Date("2026-11-27T23:00:00Z"))).toBe("closed"); // 18:00 ET
  });
});
