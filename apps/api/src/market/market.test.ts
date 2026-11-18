import { type Asset, barsResponseSchema, nyParts, snapshotsResponseSchema } from "@trading/shared";
import { describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { AlpacaProvider } from "./alpaca.js";
import { SampleProvider } from "./sample.js";
import { lastSession, MarketService } from "./service.js";

// Wednesday 2026-11-18, 13:00 New York: mid-session.
const NOW = new Date("2026-11-18T18:00:00Z");
const clock = () => NOW;

describe("SampleProvider", () => {
  const provider = new SampleProvider(clock);

  it("is deterministic", async () => {
    const a = await provider.bars("AAPL", "1Day", new Date("2026-01-01"), NOW);
    const b = await new SampleProvider(clock).bars("AAPL", "1Day", new Date("2026-01-01"), NOW);
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(200);
  });

  it("keeps daily bars consistent with intraday bars", async () => {
    const day = new Date("2026-11-17T00:00:00Z");
    const intraday = await provider.bars("MSFT", "5Min", day, new Date("2026-11-18T05:00:00Z"));
    const [daily] = await provider.bars("MSFT", "1Day", day, new Date("2026-11-18T04:00:00Z"));
    expect(intraday).toHaveLength(78);
    expect(daily?.o).toBe(intraday[0]?.o);
    expect(daily?.c).toBe(intraday.at(-1)?.c);
    expect(daily?.h).toBe(Math.max(...intraday.map((b) => b.h)));
  });

  it("does not show bars from the future", async () => {
    const today = await provider.bars("NVDA", "5Min", new Date("2026-11-18T05:00:00Z"), NOW);
    expect(today.length).toBeGreaterThan(0);
    expect(today.every((b) => b.t * 1000 < NOW.getTime())).toBe(true);
    // 09:30 → 13:00 is 42 five-minute bars.
    expect(today).toHaveLength(42);
  });

  it("starts weekly bars on Mondays", async () => {
    const weeks = await provider.bars("SPY", "1Week", new Date("2026-01-01"), NOW);
    expect(weeks.every((b) => nyParts(b.t * 1000).weekday === 1)).toBe(true);
  });

  it("snapshots the latest price", async () => {
    const snaps = await provider.snapshots(["AAPL", "NOPE"]);
    const intraday = await provider.bars("AAPL", "5Min", new Date("2026-11-18T05:00:00Z"), NOW);
    expect(Object.keys(snaps)).toEqual(["AAPL"]);
    expect(snaps.AAPL?.price).toBe(intraday.at(-1)?.c);
    expect(snaps.AAPL?.changePct).not.toBeNull();
  });
});

describe("MarketService", () => {
  const market = new MarketService(new SampleProvider(clock), clock);

  it("returns only the latest session for 1D, even on a weekend", async () => {
    const saturday = new Date("2026-11-21T16:00:00Z");
    const weekend = new MarketService(new SampleProvider(() => saturday), () => saturday);
    const res = await weekend.bars("AAPL", { range: "1D" });
    expect(res.bars).toHaveLength(78);
    expect(new Set(res.bars.map((b) => nyParts(b.t * 1000).date))).toEqual(new Set(["2026-11-20"]));
  });

  it("searches with prices", async () => {
    const results = await market.search("app");
    expect(results[0]).toMatchObject({ symbol: "AAPL", name: "Apple Inc." });
    expect(results[0]?.price).toBeTypeOf("number");
  });

  it("serves custom ranges", async () => {
    const res = await market.bars("AAPL", {
      range: "custom",
      from: "2026-11-02",
      to: "2026-11-06",
    });
    expect(res.timeframe).toBe("30Min");
    const dates = new Set(res.bars.map((b) => nyParts(b.t * 1000).date));
    expect([...dates].sort()).toEqual([
      "2026-11-02",
      "2026-11-03",
      "2026-11-04",
      "2026-11-05",
      "2026-11-06",
    ]);
  });

  it("lastSession handles an empty list", () => {
    expect(lastSession([])).toEqual([]);
  });
});

describe("AlpacaProvider", () => {
  const calls: URL[] = [];
  const responses: Record<string, unknown[]> = {};
  const fakeFetch = (async (input: URL) => {
    calls.push(input);
    const queue = responses[input.pathname] ?? [];
    const body = queue.shift();
    if (body === undefined) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(body), { status: 200 });
  }) as unknown as typeof fetch;
  const alpaca = new AlpacaProvider({ keyId: "k", secretKey: "s", fetch: fakeFetch });

  it("follows bar pagination and converts timestamps", async () => {
    responses["/v2/stocks/AAPL/bars"] = [
      {
        bars: [{ t: "2026-11-17T05:00:00Z", o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }],
        next_page_token: "p2",
      },
      {
        bars: [{ t: "2026-11-18T05:00:00Z", o: 1.5, h: 2, l: 1, c: 1.8, v: 12 }],
        next_page_token: null,
      },
    ];
    const bars = await alpaca.bars("AAPL", "1Day", new Date("2026-11-17"), NOW);
    expect(bars.map((b) => b.t)).toEqual([
      Date.parse("2026-11-17T05:00:00Z") / 1000,
      Date.parse("2026-11-18T05:00:00Z") / 1000,
    ]);
    const second = calls.at(-1);
    expect(second?.searchParams.get("page_token")).toBe("p2");
    expect(second?.searchParams.get("feed")).toBe("iex");
  });

  it("maps snapshots and skips symbols without prices", async () => {
    responses["/v2/stocks/snapshots"] = [
      {
        AAPL: {
          latestTrade: { t: "2026-11-18T17:59:00Z", p: 110 },
          latestQuote: { ap: 110.02, bp: 109.98 },
          dailyBar: { t: "", o: 101, h: 111, l: 100, c: 110, v: 1000 },
          prevDailyBar: { t: "", o: 99, h: 101, l: 98, c: 100, v: 900 },
        },
        GONE: null,
      },
    ];
    const snaps = await alpaca.snapshots(["AAPL", "GONE"]);
    expect(Object.keys(snaps)).toEqual(["AAPL"]);
    expect(snaps.AAPL).toMatchObject({ price: 110, prevClose: 100, change: 10, changePct: 0.1 });
  });

  it("derives pre-market from the clock and calendar", async () => {
    responses["/v2/clock"] = [
      { is_open: false, next_open: "2026-11-18T14:30:00Z", next_close: "x" },
    ];
    responses["/v2/calendar"] = [[{ date: "2026-11-18", open: "09:30", close: "16:00" }]];
    const status = await alpaca.marketStatus(new Date("2026-11-18T12:00:00Z")); // 07:00 NY
    expect(status).toEqual({ session: "pre", nextChange: "2026-11-18T14:30:00Z", live: true });
  });

  it("reports a holiday as closed", async () => {
    responses["/v2/clock"] = [
      { is_open: false, next_open: "2026-11-27T14:30:00Z", next_close: "x" },
    ];
    responses["/v2/calendar"] = [[]];
    const status = await alpaca.marketStatus(new Date("2026-11-26T15:00:00Z")); // Thanksgiving
    expect(status.session).toBe("closed");
  });

  it("maps upstream 422 to not found", async () => {
    await expect(alpaca.bars("ZZZZ", "1Day", new Date(), NOW)).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe("market routes", async () => {
  const app = await buildApp(loadConfig({ NODE_ENV: "test" }), {
    market: new MarketService(new SampleProvider(clock), clock),
  });

  it("serves bars", async () => {
    const res = await app.inject({ method: "GET", url: "/api/market/bars/aapl?range=6M" });
    expect(res.statusCode).toBe(200);
    const body = barsResponseSchema.parse(res.json());
    expect(body).toMatchObject({ symbol: "AAPL", timeframe: "1Day", source: "sample" });
  });

  it("404s unknown symbols and 400s bad queries", async () => {
    expect((await app.inject({ url: "/api/market/bars/ZZZZ" })).statusCode).toBe(404);
    expect((await app.inject({ url: "/api/market/bars/AAPL?range=2Y" })).statusCode).toBe(400);
    expect((await app.inject({ url: "/api/market/bars/%24%24" })).statusCode).toBe(400);
  });

  it("serves snapshots and search", async () => {
    const snaps = snapshotsResponseSchema.parse(
      (await app.inject({ url: "/api/market/snapshots?symbols=AAPL,msft" })).json(),
    );
    expect(Object.keys(snaps.snapshots).sort()).toEqual(["AAPL", "MSFT"]);
    const search = (await app.inject({ url: "/api/market/search?q=nvid" })).json();
    expect(search.results[0].symbol).toBe("NVDA");
  });
});

describe("asset names", async () => {
  const { cleanName } = await import("./alpaca.js");
  it("drops listing boilerplate", () => {
    expect(cleanName("Apple Inc. Common Stock")).toBe("Apple Inc.");
    expect(cleanName("Alphabet Inc. Class A Common Stock")).toBe("Alphabet Inc. Class A");
    expect(
      cleanName("Taiwan Semiconductor Manufacturing Company Ltd. American Depositary Shares"),
    ).toBe("Taiwan Semiconductor Manufacturing Company Ltd. ADR");
    expect(cleanName("SPDR S&P 500 ETF Trust")).toBe("SPDR S&P 500 ETF Trust");
  });
});

describe("search ranking", () => {
  const assets = [
    ["APP", "AppLovin Corporation"],
    ["APPC", "Appcoin Holdings"],
    ["APPF", "AppFolio Inc."],
    ["APPN", "Appian Corporation"],
    ["APPS", "Digital Turbine"],
    ["AAPL", "Apple Inc."],
    ["AA", "Alcoa Corporation"],
  ].map(
    ([symbol, name]) =>
      ({ symbol, name, exchange: "NASDAQ", tradable: true, fractionable: true }) as Asset,
  );
  const provider = new SampleProvider(clock);
  provider.assets = async () => assets;
  const market = new MarketService(provider, clock);

  it("puts popular companies above obscure ticker prefixes, but exact tickers first", async () => {
    expect((await market.search("app")).map((r) => r.symbol).slice(0, 2)).toEqual(["APP", "AAPL"]);
    expect((await market.search("aa"))[0]?.symbol).toBe("AA");
    expect((await market.search("apple"))[0]?.symbol).toBe("AAPL");
  });
});
