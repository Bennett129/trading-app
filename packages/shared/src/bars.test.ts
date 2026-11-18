import { describe, expect, it } from "vitest";
import { barsQuerySchema, normalizeSymbol, resolveRange, timeframeForSpan } from "./bars";
import { addDays, isWeekend, nyOffsetMs, nyParts, nyTime } from "./time";

describe("New York time helpers", () => {
  it("converts wall-clock time across DST", () => {
    expect(nyTime("2026-01-15", 9, 30).toISOString()).toBe("2026-01-15T14:30:00.000Z"); // EST
    expect(nyTime("2026-07-15", 9, 30).toISOString()).toBe("2026-07-15T13:30:00.000Z"); // EDT
    // The day DST starts (2026-03-08): 09:30 is already EDT.
    expect(nyTime("2026-03-08", 9, 30).toISOString()).toBe("2026-03-08T13:30:00.000Z");
  });

  it("reads New York parts and offsets", () => {
    const p = nyParts(Date.parse("2026-11-18T03:00:00Z"));
    expect(p.date).toBe("2026-11-17"); // still the previous evening in New York
    expect(p.hour).toBe(22);
    expect(nyOffsetMs(Date.parse("2026-11-18T03:00:00Z"))).toBe(-5 * 3600_000);
  });

  it("does date arithmetic", () => {
    expect(addDays("2026-02-28", 1)).toBe("2026-03-01");
    expect(isWeekend("2026-11-21")).toBe(true);
    expect(isWeekend("2026-11-18")).toBe(false);
  });
});

describe("ranges", () => {
  const now = new Date("2026-11-18T18:00:00Z");

  it("maps presets to bar sizes", () => {
    expect(resolveRange("1D", now)).toMatchObject({ timeframe: "5Min", lastSessionOnly: true });
    expect(resolveRange("1W", now).timeframe).toBe("30Min");
    expect(resolveRange("1M", now).timeframe).toBe("1Hour");
    expect(resolveRange("6M", now).timeframe).toBe("1Day");
    expect(resolveRange("1Y", now).timeframe).toBe("1Day");
    expect(resolveRange("ALL", now).timeframe).toBe("1Week");
  });

  it("picks a bar size for custom spans", () => {
    const day = 86_400_000;
    expect(timeframeForSpan(day)).toBe("5Min");
    expect(timeframeForSpan(7 * day)).toBe("30Min");
    expect(timeframeForSpan(30 * day)).toBe("1Hour");
    expect(timeframeForSpan(400 * day)).toBe("1Day");
    expect(timeframeForSpan(3000 * day)).toBe("1Week");
  });

  it("validates custom range queries", () => {
    expect(barsQuerySchema.safeParse({ range: "custom" }).success).toBe(false);
    expect(
      barsQuerySchema.safeParse({ range: "custom", from: "2026-02-01", to: "2026-01-01" }).success,
    ).toBe(false);
    expect(
      barsQuerySchema.safeParse({ range: "custom", from: "2026-01-01", to: "2026-02-01" }).success,
    ).toBe(true);
    expect(barsQuerySchema.parse({}).range).toBe("1M");
  });

  it("normalises tickers", () => {
    expect(normalizeSymbol(" brk-b ")).toBe("BRK.B");
  });
});
