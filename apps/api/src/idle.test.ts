/**
 * The background jobs must leave Postgres alone when there is nothing to do: on a scale-to-zero
 * host every query keeps the compute (and its bill) running for another five minutes.
 */
import { nyTime, type Snapshot } from "@trading/shared";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { createDb } from "./db/client.js";
import { orders, savedScreens, users } from "./db/schema.js";
import { openAccount } from "./engine/accounts.js";
import { AlertService } from "./engine/alerts.js";
import { TradingEngine } from "./engine/trading.js";
import { IntelService } from "./intel/service.js";
import { SampleProvider } from "./market/sample.js";
import { MarketService } from "./market/service.js";
import { notify } from "./notify/notifications.js";
import { PushService } from "./notify/push.js";
import { ScreenerService } from "./screener/service.js";
import { freshTestDb, TEST_DATABASE_URL } from "./test-db.js";

const WED = "2026-11-18";
const MIN = 60_000;

/** Fixed prices, no history: a simulated day asks far too often to generate them each time. */
class NoHistory extends SampleProvider {
  private readonly fixed = new Map<string, Promise<Record<string, Snapshot>>>();
  override async snapshots(symbols: string[]) {
    const key = symbols.join();
    const hit = this.fixed.get(key) ?? super.snapshots(symbols);
    this.fixed.set(key, hit);
    return hit;
  }
  override async bars() {
    return [];
  }
  override async dailyBars() {
    return {};
  }
}

describe.skipIf(!TEST_DATABASE_URL)("idle background jobs (Postgres)", () => {
  let database: ReturnType<typeof createDb>;
  let now = nyTime(WED, 10);
  const clock = () => now;
  let queries = 0;
  let userId = "";
  let n = 0;
  let market: MarketService;
  let engine: TradingEngine;
  let alerts: AlertService;

  beforeAll(async () => {
    database = await freshTestDb();
    for (const method of ["select", "selectDistinct", "insert", "update", "delete"] as const) {
      const original = database.db[method].bind(database.db) as (...a: unknown[]) => unknown;
      vi.spyOn(database.db, method).mockImplementation(((...a: unknown[]) => {
        queries++;
        return original(...a);
      }) as never);
    }
    for (const method of ["execute", "transaction"] as const) {
      const original = database.db[method].bind(database.db) as (...a: unknown[]) => unknown;
      vi.spyOn(database.db, method).mockImplementation(((...a: unknown[]) => {
        queries++;
        return original(...a);
      }) as never);
    }
  });
  afterAll(async () => database?.close());
  afterEach(() => vi.useRealTimers());

  beforeEach(async () => {
    now = nyTime(WED, 10);
    userId = `idle-${++n}`;
    await database.db.insert(users).values({ id: userId, email: `${userId}@example.test` });
    await openAccount(database.db, userId, 100_000);
    market = new MarketService(new SampleProvider(clock), clock);
    engine = new TradingEngine(database.db, market, clock);
    alerts = new AlertService(database.db, market, undefined, "http://localhost:3000", clock);
  });

  const during = async (run: () => Promise<unknown>) => {
    queries = 0;
    await run();
    return queries;
  };

  it("checks an active alert without querying, and notices changes", async () => {
    const a = await alerts.create(userId, { symbol: "AAPL", price: "99999" });
    await alerts.tick(); // loads the list
    now = new Date(now.getTime() + 2 * MIN);
    expect(await during(() => alerts.tick())).toBe(0);

    await alerts.update(userId, a.id, { price: "0.01", direction: "above" });
    expect(await alerts.tick()).toBe(1);
    expect(await during(() => alerts.tick())).toBeGreaterThan(0); // reloads after firing
    expect(await during(() => alerts.tick())).toBe(0);
  });

  it("expires alerts on time", async () => {
    await alerts.create(userId, {
      symbol: "AAPL",
      price: "99999",
      expiresAt: new Date(now.getTime() + 5 * MIN).toISOString(),
    });
    await alerts.tick();
    now = new Date(now.getTime() + 6 * MIN);
    await alerts.tick();
    expect((await alerts.list(userId))[0]?.status).toBe("expired");
  });

  it("leaves waiting orders alone overnight but expires day orders", async () => {
    now = nyTime(WED, 15, 55);
    const base = { symbol: "AAPL", side: "buy", type: "limit", qty: "1", limitPrice: "1" } as const;
    const day = await engine.place(userId, { ...base, tif: "day" });
    const gtc = await engine.place(userId, { ...base, tif: "gtc" });
    await engine.tick();
    now = nyTime(WED, 16, 1);
    expect((await engine.tick()).expired).toBe(1);
    now = nyTime(WED, 18);
    expect(await during(() => engine.tick())).toBe(0);
    const status = async (id: string) =>
      (await database.db.select().from(orders).where(eq(orders.id, id)))[0]?.status;
    expect(await status(day.id)).toBe("expired");
    expect(await status(gtc.id)).toBe("open");
    await engine.cancel(userId, gtc.id);
  });

  it("polls for pushes only just after a notification is written", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const vapid = { publicKey: "p", privateKey: "k", subject: "mailto:t@example.test" };
    const push = new PushService(database.db, vapid);
    const flush = vi.spyOn(push, "flush").mockResolvedValue(0);
    const settle = () => new Promise((r) => setTimeout(r, 60));
    push.start(5);
    try {
      await settle();
      expect(flush).toHaveBeenCalled(); // leftovers from before a restart
      vi.setSystemTime(Date.now() + MIN);
      await settle();
      flush.mockClear();
      await settle();
      expect(flush).not.toHaveBeenCalled();
      await notify(database.db, { userId, kind: "alert", title: "t", body: "b" });
      await settle();
      expect(flush).toHaveBeenCalled();
    } finally {
      push.stop();
    }
  });

  it("lets the database sleep outside the session on a full trading day", async () => {
    const start = nyTime(WED).getTime();
    now = new Date(start);
    const quiet = new MarketService(new NoHistory(clock), clock);
    engine = new TradingEngine(database.db, quiet, clock);
    alerts = new AlertService(database.db, quiet, undefined, "http://localhost:3000", clock);
    vi.useFakeTimers({ toFake: ["Date"], now });
    const screener = new ScreenerService(
      database.db,
      quiet,
      new IntelService(null, quiet, clock),
      clock,
    );
    await database.db
      .insert(savedScreens)
      .values({ userId, name: "Daily", filters: {}, alert: true });
    await alerts.create(userId, { symbol: "AAPL", price: "99999", trigger: "touch" });
    await engine.place(userId, {
      symbol: "AAPL",
      side: "buy",
      type: "limit",
      tif: "gtc",
      qty: "1",
      limitPrice: "1",
    });

    let awakeMinutes = 0;
    let sleepsAt = 0;
    for (let m = 0; m < 24 * 60; m++) {
      now = new Date(start + m * MIN);
      vi.setSystemTime(now);
      const used = await during(async () => {
        await engine.tick();
        await alerts.tick();
        await screener.runAlerts();
      });
      if (used) sleepsAt = m + 5; // Neon suspends after 5 idle minutes
      if (m < sleepsAt) awakeMinutes++;
    }
    console.log(`database awake ${(awakeMinutes / 60).toFixed(2)} h on a trading day`);
    expect(awakeMinutes).toBeGreaterThan(6 * 60); // the session itself: orders and equity points
    expect(awakeMinutes).toBeLessThan(7.5 * 60);
  }, 25_000);
});
