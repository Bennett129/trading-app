import {
  type Bar,
  nyTime,
  type ScreenRow,
  savedScreenSchema,
  screenFiltersSchema,
  screenResultSchema,
} from "@trading/shared";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import type { createDb } from "../db/client.js";
import { notifications, savedScreens } from "../db/schema.js";
import { IntelClient } from "../intel/client.js";
import { SampleProvider } from "../market/sample.js";
import { MarketService } from "../market/service.js";
import { freshTestDb, TEST_DATABASE_URL } from "../test-db.js";
import { matches, rsi, technicals } from "./service.js";

const day = (i: number, c: number, extra: Partial<Bar> = {}): Bar => ({
  t: 1_700_000_000 + i * 86_400,
  o: c,
  h: c + 1,
  l: c - 1,
  c,
  v: 1_000_000,
  ...extra,
});

describe("screener math", () => {
  it("computes RSI like Wilder", () => {
    expect(rsi([1, 2, 3])).toBeNull();
    const up = Array.from({ length: 30 }, (_, i) => 100 + i);
    expect(rsi(up)).toBe(100);
    const flat = Array.from({ length: 30 }, () => 100);
    expect(rsi(flat)).toBe(50);
    const zigzag = Array.from({ length: 60 }, (_, i) => 100 + (i % 2 ? 1 : -1));
    expect(rsi(zigzag)).toBeGreaterThan(45);
    expect(rsi(zigzag)).toBeLessThan(55);
  });

  it("derives returns, moving averages and distance from the high", () => {
    const bars = Array.from({ length: 260 }, (_, i) => day(i, 100 + i * 0.5));
    const t = technicals("X", "X Corp", bars);
    const last = 100 + 259 * 0.5;
    expect(t?.price).toBe(last);
    expect(t?.ret1M).toBeCloseTo(last / (last - 21 * 0.5) - 1, 6);
    expect(t?.sma200).toBeCloseTo(last - 99.5 * 0.5, 6);
    expect(t?.vsSma200).toBeGreaterThan(0);
    expect(t?.fromHigh).toBeCloseTo(last / (last + 1) - 1, 6);
    expect(t?.spark).toHaveLength(30);
    // a live price overrides the last close
    expect(technicals("X", "X", bars, { price: 50, changePct: -0.5 })?.changePct).toBe(-0.5);
    expect(technicals("X", "X", [])).toBeNull();
  });

  it("applies filters, failing set filters when data is missing", () => {
    const row: ScreenRow = {
      symbol: "ABC",
      name: "Alpha Beta",
      price: 50,
      changePct: 0.02,
      ret1M: 0.05,
      ret3M: 0.12,
      rsi14: 30,
      sma50: 48,
      sma200: 45,
      vsSma200: 0.11,
      fromHigh: -0.02,
      avgVolume: 2e6,
      spark: [],
      sector: "Technology",
      marketCap: 5e9,
      pe: 18,
      netMargin: 0.2,
      upside: null,
      insiderNet90d: 250_000,
      nextEarnings: "2026-11-20",
    };
    const f = (x: object) => screenFiltersSchema.parse(x);
    const today = "2026-11-18";
    expect(matches(row, f({}), today)).toBe(true);
    expect(matches(row, f({ rsiMax: 35, vsSma200Min: 0 }), today)).toBe(true);
    expect(matches(row, f({ rsiMax: 25 }), today)).toBe(false);
    expect(matches(row, f({ upsideMin: 0.1 }), today)).toBe(false); // unknown upside
    expect(matches(row, f({ sectors: ["Technology"] }), today)).toBe(true);
    expect(matches(row, f({ sectors: ["Energy"] }), today)).toBe(false);
    expect(matches(row, f({ text: "beta" }), today)).toBe(true);
    expect(matches(row, f({ text: "AB" }), today)).toBe(true);
    expect(matches(row, f({ text: "zzz" }), today)).toBe(false);
    expect(matches(row, f({ earningsWithinDays: 7 }), today)).toBe(true);
    expect(matches(row, f({ earningsWithinDays: 1 }), today)).toBe(false);
    expect(matches(row, f({ insiderNetMin: 100_000, peMax: 20 }), today)).toBe(true);
  });
});

describe.skipIf(!TEST_DATABASE_URL)("screener API (Postgres)", () => {
  const NOW = nyTime("2026-11-18", 17); // after the close: screen alerts may run
  const clock = () => NOW;
  let database: ReturnType<typeof createDb>;
  let app: FastifyInstance;
  const links: string[] = [];
  let intelUp = true;

  // market-intel stand-in: every symbol is a profitable tech company with insider buying
  const fakeFetch = (async (input: string | URL) => {
    if (!intelUp) throw new TypeError("fetch failed");
    const url = new URL(String(input));
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    const meta = { sources: ["sec_edgar"], stale: false, warnings: [] };
    if (url.pathname.endsWith("/profile")) return json({ name: "Co", sector: "Technology", meta });
    if (url.pathname.endsWith("/fundamentals")) {
      return json({ ttm: {}, ratios: { pe: 22, market_cap: 1e11, net_margin: 0.25 }, meta });
    }
    if (url.pathname.endsWith("/analysts")) {
      return new Response(JSON.stringify({ error: "dataset_unavailable", message: "yahoo off" }), {
        status: 503,
      });
    }
    if (url.pathname.endsWith("/insiders")) {
      return json({
        transactions: [],
        summary: [
          {
            days: 90,
            buys: 2,
            sells: 0,
            buy_value: 300000,
            sell_value: 0,
            net_value: 300000,
            distinct_buyers: 2,
            distinct_sellers: 0,
            planned_sell_value: 0,
          },
        ],
        meta,
      });
    }
    if (url.pathname.endsWith("/events")) {
      return json({
        upcoming: [{ date: "2026-11-24", type: "earnings", title: "Earnings" }],
        past: [],
        meta,
      });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  async function signIn(email: string) {
    await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/magic-link",
      headers: { origin: "http://localhost:3000", "content-type": "application/json" },
      payload: { email, callbackURL: "/" },
    });
    const link = new URL(links.at(-1) ?? "");
    const res = await app.inject({ url: link.pathname + link.search });
    return ([] as string[])
      .concat(res.headers["set-cookie"] ?? [])
      .map((c) => c.split(";")[0])
      .join("; ");
  }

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
        intel: new IntelClient({ baseUrl: "http://intel.test", fetch: fakeFetch }),
        clock,
        mailer: { sendMagicLink: async (_to, url) => void links.push(url), send: async () => {} },
      },
    );
  });
  afterAll(async () => {
    await app?.close();
    await database?.close();
  });

  it("screens technicals now and company data once warmed", async () => {
    const cookie = await signIn("screen@example.test");
    const query = (body: object) =>
      app.inject({
        method: "POST",
        url: "/api/screener/query",
        headers: { cookie },
        payload: body,
      });

    const first = screenResultSchema.parse((await query({})).json());
    expect(first.scanned).toBeGreaterThan(5);
    expect(first.rows[0]?.rsi14).not.toBeNull();
    expect(first.companyData.ready).toBe(0);
    expect(first.warnings.join()).toMatch(/still loading/);
    const sortedByChange = first.rows.map((r) => r.changePct ?? 0);
    expect([...sortedByChange].sort((a, b) => b - a)).toEqual(sortedByChange);

    // company filters skip unwarmed symbols
    expect(screenResultSchema.parse((await query({ peMax: 30 })).json()).total).toBe(0);

    const screener = app.screener;
    if (!screener) throw new Error("no screener");
    for (const r of first.rows.slice(0, 3)) expect(await screener.warm(r.symbol)).toBe(true);
    const warmed = screenResultSchema.parse(
      (
        await query({
          peMax: 30,
          insiderNetMin: 100000,
          earningsWithinDays: 7,
          sort: "symbol",
          dir: "asc",
        })
      ).json(),
    );
    expect(warmed.total).toBe(3);
    expect(warmed.rows[0]).toMatchObject({
      sector: "Technology",
      pe: 22,
      insiderNet90d: 300000,
      nextEarnings: "2026-11-24",
      upside: null,
    });
    expect(warmed.sectors).toEqual(["Technology"]);

    // market-intel down: warm reports "retry later"
    intelUp = false;
    expect(await screener.warm("MSFT")).toBe(false);
    intelUp = true;

    expect((await query({ rsiMin: "x" })).statusCode).toBe(400);
  }, 30_000);

  it("saves screens and alerts on new matches once a day", async () => {
    const cookie = await signIn("screens@example.test");
    const created = await app.inject({
      method: "POST",
      url: "/api/me/screens",
      headers: { cookie },
      payload: { name: "Everything", filters: { sort: "symbol" }, alert: true },
    });
    expect(created.statusCode).toBe(201);
    const screen = savedScreenSchema.parse(created.json());
    const list = await app.inject({ url: "/api/me/screens", headers: { cookie } });
    expect(list.json().screens).toHaveLength(1);

    const screener = app.screener;
    if (!screener) throw new Error("no screener");
    // first run records matches without notifying
    expect(await screener.runAlerts(true)).toBe(0);
    const [row] = await database.db
      .select()
      .from(savedScreens)
      .where(eq(savedScreens.id, screen.id));
    expect(row?.lastMatches?.length).toBeGreaterThan(0);
    // pretend yesterday matched one symbol fewer: today's run reports it as new
    await database.db
      .update(savedScreens)
      .set({ lastMatches: row?.lastMatches?.slice(1), lastRunAt: nyTime("2026-11-17", 17) })
      .where(eq(savedScreens.id, screen.id));
    expect(await screener.runAlerts(true)).toBe(1);
    const notes = await database.db.select().from(notifications);
    expect(notes.at(-1)?.title).toMatch(/Everything.*1 new match/);
    // already ran today
    expect(await screener.runAlerts(true)).toBe(0);

    const patched = await app.inject({
      method: "PATCH",
      url: `/api/me/screens/${screen.id}`,
      headers: { cookie },
      payload: { alert: false, name: "Renamed" },
    });
    expect(patched.json()).toMatchObject({ alert: false, name: "Renamed" });
    const other = await signIn("intruder@example.test");
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/me/screens/${screen.id}`,
          headers: { cookie: other },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/me/screens/${screen.id}`,
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(204);
  });
});
