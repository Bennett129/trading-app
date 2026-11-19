import { type Bar, nyTime, replayViewSchema } from "@trading/shared";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import type { createDb } from "../db/client.js";
import { SampleProvider } from "../market/sample.js";
import { MarketService } from "../market/service.js";
import { freshTestDb, TEST_DATABASE_URL } from "../test-db.js";
import { cancelOrder, equityAt, initialState, placeOrder, ReplayError, step } from "./sim.js";

const bar = (i: number, o: number, h: number, l: number, c: number): Bar => ({
  t: 1_700_000_000 + i * 86_400,
  o,
  h,
  l,
  c,
  v: 1000,
});

// 0: context, 1: gap up open 102, 2: dips to 95, 3: spikes to 110, 4: gaps down open 90
const BARS = [
  bar(0, 100, 101, 99, 100),
  bar(1, 102, 104, 101, 103),
  bar(2, 103, 103, 95, 96),
  bar(3, 97, 110, 96, 108),
  bar(4, 90, 92, 88, 91),
];

describe("replay simulator", () => {
  it("fills market orders at the next bar's open, never the bar it was placed on", () => {
    let s = initialState(0, 10_000);
    s = placeOrder(s, { side: "buy", type: "market", qty: "10" });
    expect(s.fills).toHaveLength(0);
    s = step(s, BARS, 1);
    expect(s.fills[0]).toMatchObject({ bar: 1, price: "102.0000", amount: "1020.00" });
    expect(s.cash).toBe("8980.00");
    expect(s.position.qty).toBe("10.000000");
    expect(equityAt(s, BARS)).toBeCloseTo(8980 + 10 * 103);
  });

  it("uses the live engine's limit and stop rules, including gaps", () => {
    let s = step(
      placeOrder(initialState(0, 10_000), { side: "buy", type: "market", qty: "10" }),
      BARS,
      1,
    );
    s = placeOrder(s, { side: "buy", type: "limit", qty: "5", limitPrice: "97" });
    s = placeOrder(s, { side: "sell", type: "limit", qty: "5", limitPrice: "109" });
    s = placeOrder(s, { side: "sell", type: "stop", qty: "5", stopPrice: "93" });
    s = step(s, BARS, 1); // bar 2 low 95: buy limit 97 fills at 97
    expect(s.fills.at(-1)).toMatchObject({ bar: 2, side: "buy", price: "97.0000" });
    s = step(s, BARS, 1); // bar 3 high 110: sell limit 109 fills at 109
    expect(s.fills.at(-1)).toMatchObject({ bar: 3, side: "sell", price: "109.0000" });
    s = step(s, BARS, 5); // bar 4 gaps to 90 through the 93 stop: fills at the open
    expect(s.fills.at(-1)).toMatchObject({ bar: 4, side: "sell", price: "90.0000" });
    expect(s.cursor).toBe(4); // stops at the last bar
    expect(s.position.qty).toBe("5.000000");
    const avg = (10 * 102 + 5 * 97) / 15; // 100.33
    expect(Number(s.position.realizedPnl)).toBeCloseTo(5 * (109 - avg) + 5 * (90 - avg), 1);
  });

  it("rejects what a cash account can't do", () => {
    const s = initialState(0, 1_000);
    expect(() => placeOrder(s, { side: "sell", type: "market", qty: "1" })).toThrow(ReplayError);
    expect(() => placeOrder(s, { side: "buy", type: "limit", qty: "1" })).toThrow(/limit price/);
    const big = step(placeOrder(s, { side: "buy", type: "market", qty: "50" }), BARS, 1);
    expect(big.orders[0]).toMatchObject({ status: "rejected" });
    expect(big.cash).toBe("1000.00");
    const placed = placeOrder(s, { side: "buy", type: "limit", qty: "1", limitPrice: "50" });
    const canceled = cancelOrder(placed, "o1");
    expect(canceled.orders[0]?.status).toBe("canceled");
    expect(() => cancelOrder(canceled, "o1")).toThrow(/open orders/);
    expect(step(canceled, BARS, 4).fills).toHaveLength(0);
  });
});

describe.skipIf(!TEST_DATABASE_URL)("replay API (Postgres)", () => {
  const NOW = nyTime("2026-11-18", 12);
  const clock = () => NOW;
  let database: ReturnType<typeof createDb>;
  let app: FastifyInstance;
  const links: string[] = [];

  beforeAll(async () => {
    database = await freshTestDb();
    app = await buildApp(
      loadConfig({
        NODE_ENV: "test",
        DATABASE_URL: TEST_DATABASE_URL,
        BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-1234",
      }),
      {
        db: database.db,
        market: new MarketService(new SampleProvider(clock), clock),
        intel: null,
        clock,
        mailer: { sendMagicLink: async (_to, url) => void links.push(url), send: async () => {} },
      },
    );
  });
  afterAll(async () => {
    await app?.close();
    await database?.close();
  });

  it("replays bars without revealing the future", async () => {
    await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/magic-link",
      headers: { origin: "http://localhost:3000", "content-type": "application/json" },
      payload: { email: "replay@example.test", callbackURL: "/" },
    });
    const link = new URL(links.at(-1) ?? "");
    const signed = await app.inject({ url: link.pathname + link.search });
    const cookie = ([] as string[])
      .concat(signed.headers["set-cookie"] ?? [])
      .map((c) => c.split(";")[0])
      .join("; ");

    const created = await app.inject({
      method: "POST",
      url: "/api/replay/sessions",
      headers: { cookie },
      payload: { symbol: "AAPL", start: "2026-06-01", timeframe: "1Day", startingCash: 5000 },
    });
    expect(created.statusCode).toBe(201);
    const v = replayViewSchema.parse(created.json());
    expect(v.bars).toHaveLength(v.startIndex); // only history before the start
    expect(v.totalBars).toBeGreaterThan(v.bars.length);
    const lastShown = v.bars.at(-1)?.t ?? 0;
    expect(lastShown).toBeLessThan(nyTime("2026-06-01").getTime() / 1000);

    const buy = await app.inject({
      method: "POST",
      url: `/api/replay/sessions/${v.id}/orders`,
      headers: { cookie },
      payload: { side: "buy", type: "market", qty: "10" },
    });
    expect(buy.statusCode).toBe(201);
    const stepped = replayViewSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/replay/sessions/${v.id}/step`,
          headers: { cookie },
          payload: { bars: 5 },
        })
      ).json(),
    );
    expect(stepped.bars).toHaveLength(v.bars.length + 5);
    expect(stepped.fills).toHaveLength(1);
    expect(stepped.fills[0]?.price).toBe(stepped.bars[v.bars.length]?.o.toFixed(4));
    expect(stepped.position.qty).toBe("10.000000");

    const bad = await app.inject({
      method: "POST",
      url: `/api/replay/sessions/${v.id}/orders`,
      headers: { cookie },
      payload: { side: "sell", type: "market", qty: "50" },
    });
    expect(bad.statusCode).toBe(422);

    const list = await app.inject({ url: "/api/replay/sessions", headers: { cookie } });
    expect(list.json().sessions[0]).toMatchObject({ symbol: "AAPL", startingCash: "5000.00" });

    const future = await app.inject({
      method: "POST",
      url: "/api/replay/sessions",
      headers: { cookie },
      payload: { symbol: "AAPL", start: "2026-11-18" },
    });
    expect(future.statusCode).toBe(422);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/replay/sessions/${v.id}`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(204);
  }, 30_000);
});
