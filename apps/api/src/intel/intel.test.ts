import {
  stockAnalystsSchema,
  stockEventsSchema,
  stockInsidersSchema,
  stockLevelsSchema,
  stockOverviewSchema,
} from "@trading/shared";
import { describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { SampleProvider } from "../market/sample.js";
import { MarketService } from "../market/service.js";
import { IntelClient } from "./client.js";

const NOW = new Date("2026-11-18T17:00:00Z");
const clock = () => NOW;
const meta = (extra: object = {}) => ({
  sources: ["sec_edgar"],
  stale: false,
  warnings: [],
  yahoo_enabled: true,
  ...extra,
});

const PROFILE = {
  symbol: "AAPL",
  name: "Apple Inc.",
  sic_description: "Electronic Computers",
  sector: "Technology",
  meta: meta(),
};
const FUNDAMENTALS = {
  symbol: "AAPL",
  ttm: { revenue: 400e9, net_income: 100e9 },
  ratios: { pe: 30.5, net_margin: 0.25, market_cap: 3.2e12 },
  shares_outstanding: 15e9,
  price_used: 213.4,
  meta: meta(),
};
const EVENTS = {
  symbol: "AAPL",
  upcoming: [
    {
      date: "2027-01-29",
      type: "earnings",
      title: "Earnings",
      confirmed: false,
      details: { eps_estimate: 2.4 },
    },
  ],
  past: [
    {
      date: "2026-10-30",
      type: "earnings",
      title: "Earnings",
      details: { eps_actual: 1.85, eps_estimate: 1.78, surprise: 0.039 },
    },
    {
      date: "2026-10-31",
      type: "earnings_release",
      title: "Earnings release (8-K Item 2.02)",
      url: "https://sec/8k",
    },
    {
      date: "2026-07-31",
      type: "earnings_release",
      title: "Earnings release (8-K Item 2.02)",
      url: "https://sec/8k2",
    },
    {
      date: "2026-08-11",
      type: "ex_dividend",
      title: "Ex-dividend date",
      details: { amount: 0.26 },
    },
    { date: "2026-08-01", type: "filing", title: "Quarterly report (10-Q)" },
  ],
  meta: meta({ sources: ["sec_edgar", "yahoo_finance"] }),
};
const INSIDERS = {
  symbol: "AAPL",
  transactions: [
    {
      filing_date: "2026-11-12",
      transaction_date: "2026-11-10",
      insider_name: "DOE JANE",
      roles: ["Director"],
      code: "P",
      shares: 2000,
      price: 100,
      value: 200000,
      is_open_market: true,
      url: "u1",
    },
    {
      filing_date: "2026-11-12",
      transaction_date: "2026-11-10",
      insider_name: "ROE RICH",
      roles: ["CFO"],
      code: "P",
      shares: 1000,
      price: 100,
      value: 100000,
      is_open_market: true,
      url: "u2",
    },
    {
      filing_date: "2026-10-03",
      transaction_date: "2026-10-01",
      insider_name: "COOK TIM",
      roles: ["CEO"],
      code: "S",
      shares: 5000,
      price: 200,
      value: 1e6,
      is_open_market: true,
      is_10b5_1_plan: true,
      url: "u3",
    },
    {
      filing_date: "2026-10-03",
      transaction_date: "2026-10-01",
      insider_name: "COOK TIM",
      roles: ["CEO"],
      code: "M",
      shares: 5000,
      is_derivative: true,
      url: "u4",
    },
  ],
  summary: [
    {
      days: 90,
      buys: 2,
      sells: 1,
      buy_value: 300000,
      sell_value: 1e6,
      net_value: -700000,
      distinct_buyers: 2,
      distinct_sellers: 1,
      planned_sell_value: 1e6,
    },
  ],
  meta: meta(),
};
const ANALYSTS = {
  symbol: "AAPL",
  price_targets: {
    current_price: 213,
    low: 180,
    high: 300,
    mean: 250,
    median: 245,
    upside_to_mean: 0.17,
  },
  recommendation_trend: [
    { period: "0m", strong_buy: 5, buy: 20, hold: 10, sell: 1, strong_sell: 0, score: 2.1 },
  ],
  rating_changes: [
    {
      date: "2026-11-05T00:00:00",
      firm: "Big Bank",
      from_grade: "Hold",
      to_grade: "Buy",
      action: "up",
      price_target: 260,
      prior_price_target: 220,
    },
    { date: "2026-09-01T00:00:00", firm: "Other Co", to_grade: "Neutral", action: "main" },
  ],
  net_upgrades_90d: 1,
  meta: meta({ sources: ["yahoo_finance"] }),
};

type Handler = (url: URL, init?: RequestInit) => Response | Promise<Response>;

function fakeIntel(handler: Handler) {
  const calls: { url: URL; init?: RequestInit }[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  return {
    client: new IntelClient({ baseUrl: "http://intel.test/", apiKey: "k", fetch: fetchImpl }),
    calls,
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function routes(overrides: Record<string, () => Response> = {}): Handler {
  return (url) => {
    const p = url.pathname;
    for (const [k, v] of Object.entries(overrides)) if (p.endsWith(k)) return v();
    if (p === "/health") return json({ providers: { yahoo_finance: { enabled: true } } });
    if (p.endsWith("/profile")) return json(PROFILE);
    if (p.endsWith("/fundamentals")) return json(FUNDAMENTALS);
    if (p.endsWith("/events")) return json(EVENTS);
    if (p.endsWith("/insiders")) return json(INSIDERS);
    if (p.endsWith("/analysts")) return json(ANALYSTS);
    return json({ error: "not_found", message: "nope" }, 404);
  };
}

async function app(handler: Handler | null) {
  const fake = handler ? fakeIntel(handler) : null;
  const a = await buildApp(loadConfig({ NODE_ENV: "test" }), {
    market: new MarketService(new SampleProvider(clock), clock),
    intel: fake?.client ?? null,
    clock,
  });
  return { app: a, calls: fake?.calls ?? [] };
}

describe("market-intel integration", () => {
  it("merges profile and fundamentals into an overview, sending the API key", async () => {
    const { app: a, calls } = await app(routes());
    const res = await a.inject({ url: "/api/stocks/aapl/overview" });
    expect(res.statusCode).toBe(200);
    const body = stockOverviewSchema.parse(res.json());
    expect(body).toMatchObject({
      symbol: "AAPL",
      name: "Apple Inc.",
      sector: "Technology",
      industry: "Electronic Computers",
    });
    expect(body.ratios.pe).toBe(30.5);
    const fund = calls.find((c) => c.url.pathname.endsWith("/fundamentals"));
    expect(fund?.url.searchParams.get("price")).toMatch(/^\d/);
    expect(new Headers(fund?.init?.headers).get("x-api-key")).toBe("k");
  });

  it("flattens events, insider trades and analyst actions into chart markers", async () => {
    const { app: a } = await app(routes());
    const res = await a.inject({ url: "/api/stocks/AAPL/events?from=2026-06-01&to=2027-03-01" });
    const { events, meta: m } = stockEventsSchema.parse(res.json());
    const kinds = events.map((e) => `${e.date} ${e.kind}`);
    expect(kinds).toEqual([
      "2026-07-31 earnings", // 8-K used because Yahoo had no earnings near it
      "2026-08-11 dividend",
      "2026-09-01 analyst_other",
      "2026-10-01 insider_sell",
      "2026-10-30 earnings", // the 8-K a day later is merged into this one
      "2026-11-05 analyst_up",
      "2026-11-10 insider_buy",
      "2027-01-29 earnings",
    ]);
    const beat = events.find((e) => e.date === "2026-10-30");
    expect(beat?.title).toBe("Earnings beat (+3.9%)");
    expect(beat?.detail).toBe("EPS 1.85 vs est. 1.78");
    const buy = events.find((e) => e.kind === "insider_buy");
    expect(buy).toMatchObject({ value: 300000, title: "Insider buying $300K" });
    expect(buy?.detail).toContain("DOE JANE (Director)");
    expect(events.find((e) => e.kind === "analyst_up")?.title).toBe("Big Bank upgrades Hold → Buy");
    expect(events.at(-1)?.upcoming).toBe(true);
    expect(m.sources).toEqual(["sec_edgar", "yahoo_finance"]);
  });

  it("degrades to a warning when Yahoo is off for analysts", async () => {
    const { app: a } = await app(
      routes({
        "/analysts": () =>
          json({ error: "dataset_unavailable", message: "'analysts' requires Yahoo Finance" }, 503),
      }),
    );
    const res = await a.inject({ url: "/api/stocks/AAPL/events" });
    expect(res.statusCode).toBe(200);
    const body = stockEventsSchema.parse(res.json());
    expect(body.events.some((e) => e.kind.startsWith("analyst"))).toBe(false);
    expect(body.meta.warnings.join()).toMatch(/Analyst actions: needs Yahoo/);

    const direct = await a.inject({ url: "/api/stocks/AAPL/analysts" });
    expect(direct.statusCode).toBe(503);
    expect(direct.json()).toMatchObject({
      error: "intel_unavailable",
      reason: "dataset_unavailable",
    });
  });

  it("maps insiders and analysts", async () => {
    const { app: a } = await app(routes());
    const ins = stockInsidersSchema.parse(
      (await a.inject({ url: "/api/stocks/AAPL/insiders" })).json(),
    );
    expect(ins.trades).toHaveLength(3); // derivative row dropped
    expect(ins.trades.map((t) => t.side)).toEqual(["buy", "buy", "sell"]);
    expect(ins.trades[2]?.plan).toBe(true);
    const an = stockAnalystsSchema.parse(
      (await a.inject({ url: "/api/stocks/AAPL/analysts" })).json(),
    );
    expect(an.targets?.mean).toBe(250);
    expect(an.changes[0]).toMatchObject({ firm: "Big Bank", from: "Hold", to: "Buy" });
  });

  it("sends our own daily bars to market-intel for levels", async () => {
    let posted: { symbol: string; bars: { t: string; c: number }[] } | null = null;
    let posts = 0;
    const { app: a } = await app((url, init) => {
      if (url.pathname === "/v1/technicals/levels") {
        posts++;
        posted = JSON.parse(String(init?.body));
        return json({
          symbol: "AAPL",
          levels: [
            {
              price: 200,
              kind: "support",
              strength: 1,
              touches: 4,
              touch_times: [],
              first: "2026-03-01T00:00:00Z",
              last: "2026-10-01T00:00:00Z",
              broken: false,
            },
          ],
          channel: {
            direction: "up",
            slope_per_day: 0.2,
            r2: 0.8,
            upper: [
              { t: "2026-05-01T00:00:00Z", price: 190 },
              { t: "2026-11-17T00:00:00Z", price: 230 },
            ],
            middle: [
              { t: "2026-05-01T00:00:00Z", price: 180 },
              { t: "2026-11-17T00:00:00Z", price: 220 },
            ],
            lower: [
              { t: "2026-05-01T00:00:00Z", price: 170 },
              { t: "2026-11-17T00:00:00Z", price: 210 },
            ],
          },
          atr: 3.2,
          bars_used: 250,
          meta: meta({ sources: [] }),
        });
      }
      return json({}, 404);
    });
    const res = await a.inject({ url: "/api/stocks/AAPL/levels" });
    expect(res.statusCode).toBe(200);
    const body = stockLevelsSchema.parse(res.json());
    expect(body.levels[0]?.kind).toBe("support");
    expect(body.channel?.slopePerDay).toBe(0.2);
    expect(posted).not.toBeNull();
    const p = posted as unknown as { symbol: string; bars: { t: string; c: number }[] };
    expect(p.symbol).toBe("AAPL");
    expect(p.bars.length).toBeGreaterThan(200);
    expect(p.bars[0]?.t).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // cached: a second request doesn't post again
    await a.inject({ url: "/api/stocks/AAPL/levels" });
    expect(posts).toBe(1);
  });

  it("explains why data is missing", async () => {
    const none = await app(null);
    const r1 = await none.app.inject({ url: "/api/stocks/AAPL/overview" });
    expect(r1.statusCode).toBe(503);
    expect(r1.json()).toMatchObject({ reason: "unconfigured" });
    expect((await none.app.inject({ url: "/api/intel/status" })).json()).toEqual({
      configured: false,
      reachable: false,
      yahooEnabled: null,
    });

    const down = await app(() => {
      throw new TypeError("fetch failed");
    });
    const r2 = await down.app.inject({ url: "/api/stocks/AAPL/events" });
    expect(r2.statusCode).toBe(503);
    expect(r2.json()).toMatchObject({ reason: "unreachable" });

    const missing = await app(routes());
    const r3 = await missing.app.inject({ url: "/api/stocks/ZZZZ/levels" });
    expect(r3.statusCode).toBe(404);
    expect((await missing.app.inject({ url: "/api/stocks/bad$/overview" })).statusCode).toBe(400);
    expect((await missing.app.inject({ url: "/api/intel/status" })).json()).toMatchObject({
      reachable: true,
      yahooEnabled: true,
    });
  });
});
