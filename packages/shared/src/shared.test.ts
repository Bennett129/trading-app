import { describe, expect, it } from "vitest";
import { approximateUsSession } from "./market";
import { DEFAULT_PREFERENCES, parsePreferences } from "./preferences";
import { rankSymbols } from "./symbols";

describe("rankSymbols", () => {
  const entries = [
    { symbol: "AAPL", name: "Apple Inc." },
    { symbol: "AA", name: "Alcoa Corporation" },
    { symbol: "AAL", name: "American Airlines Group" },
    { symbol: "MSFT", name: "Microsoft Corporation" },
    { symbol: "PINS", name: "Pinterest, Inc." },
  ];

  it("puts exact ticker first, then prefixes, then name matches", () => {
    expect(rankSymbols("aa", entries).map((e) => e.symbol)).toEqual(["AA", "AAL", "AAPL"]);
    expect(rankSymbols("apple", entries).map((e) => e.symbol)).toEqual(["AAPL"]);
    expect(rankSymbols("corp", entries).map((e) => e.symbol)).toEqual(["AA", "MSFT"]);
  });

  it("respects the limit and boost", () => {
    expect(rankSymbols("a", entries, 2)).toHaveLength(2);
    const boosted = rankSymbols("aa", entries, 5, (e) => (e.symbol === "AAPL" ? 1000 : 0));
    expect(boosted[0]?.symbol).toBe("AAPL");
  });

  it("returns nothing for a blank query", () => {
    expect(rankSymbols("  ", entries)).toEqual([]);
  });
});

describe("parsePreferences", () => {
  it("returns defaults for missing or malformed input", () => {
    expect(parsePreferences(undefined)).toEqual(DEFAULT_PREFERENCES);
    expect(parsePreferences("{not json")).toEqual(DEFAULT_PREFERENCES);
  });

  it("keeps valid fields and repairs invalid ones individually", () => {
    const prefs = parsePreferences(JSON.stringify({ fontScale: "xl", palette: "neon" }));
    expect(prefs.fontScale).toBe("xl");
    expect(prefs.palette).toBe("green-red");
  });
});

describe("approximateUsSession", () => {
  // 2026-11-18 is a Wednesday; New York is UTC-5 in November.
  it.each([
    ["2026-11-18T13:00:00Z", "pre"], // 08:00 ET
    ["2026-11-18T15:00:00Z", "open"], // 10:00 ET
    ["2026-11-18T22:00:00Z", "post"], // 17:00 ET
    ["2026-11-19T03:00:00Z", "closed"], // 22:00 ET
    ["2026-11-21T15:00:00Z", "closed"], // Saturday
  ])("%s → %s", (iso, expected) => {
    expect(approximateUsSession(new Date(iso))).toBe(expected);
  });
});
