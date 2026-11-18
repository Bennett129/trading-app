/**
 * Phase 4: stops, trailing stops, brackets, OCO and corporate actions, against a real Postgres
 * with sample prices and a controllable clock. Runs only when TEST_DATABASE_URL is set.
 */
import { nyTime } from "@trading/shared";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { createDb } from "../db/client.js";
import { ledgerEntries, orders, paperAccounts, positions, users } from "../db/schema.js";
import type { CorporateAction } from "../market/provider.js";
import { SampleProvider } from "../market/sample.js";
import { MarketService } from "../market/service.js";
import { freshTestDb, TEST_DATABASE_URL } from "../test-db.js";
import { openAccount } from "./accounts.js";
import { applyCorporateActions } from "./corporate-actions.js";
import { TradingEngine } from "./trading.js";

const at = (date: string, hh: number, mm = 0) => nyTime(date, hh, mm);
const WED = "2026-11-18";

class ActionsProvider extends SampleProvider {
  actions: CorporateAction[] = [];
  override async corporateActions() {
    return this.actions;
  }
}

describe.skipIf(!TEST_DATABASE_URL)("advanced orders (Postgres)", () => {
  let database: ReturnType<typeof createDb>;
  let now = at(WED, 10);
  const clock = () => now;
  const provider = new ActionsProvider(clock);
  const market = new MarketService(provider, clock);
  /** Sees the whole day, for picking prices the tests know will (or won't) be reached. */
  const lookahead = new SampleProvider(() => at(WED, 16));
  let engine: TradingEngine;
  let userId = "";
  let n = 0;

  beforeAll(async () => {
    database = await freshTestDb();
  });
  afterAll(async () => database?.close());

  beforeEach(async () => {
    now = at(WED, 10);
    provider.actions = [];
    userId = `adv-${++n}`;
    await database.db.insert(users).values({ id: userId, email: `${userId}@example.test` });
    const account = await openAccount(database.db, userId, 100_000);
    // Opened well before the simulated week, so ex-dates in it count.
    await database.db
      .update(paperAccounts)
      .set({ createdAt: new Date("2026-11-01T00:00:00Z") })
      .where(eq(paperAccounts.id, account.id));
    // Fresh engine per test: its once-a-minute bar check must not carry over.
    engine = new TradingEngine(database.db, market, clock);
  });

  const accountId = async () => {
    const [a] = await database.db
      .select()
      .from(paperAccounts)
      .where(and(eq(paperAccounts.userId, userId), eq(paperAccounts.status, "active")));
    if (!a) throw new Error("no account");
    return a;
  };
  const order = async (id: string) => {
    const [o] = await database.db.select().from(orders).where(eq(orders.id, id));
    if (!o) throw new Error("no order");
    return o;
  };
  const expectBalanced = async () => {
    const a = await accountId();
    const [ledger] = await database.db
      .select({ total: sql<string>`sum(${ledgerEntries.amount})` })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.accountId, a.id));
    expect(ledger?.total).toBe(a.cash);
  };
  /** Price extremes between two times (5-minute sample bars). */
  const range = async (symbol: string, from: Date, to: Date) => {
    const bars = await lookahead.bars(symbol, "5Min", from, to);
    return { low: Math.min(...bars.map((b) => b.l)), high: Math.max(...bars.map((b) => b.h)) };
  };

  it("triggers a sell stop from 1-minute bars and fills no better than the stop", async () => {
    await engine.place(userId, { symbol: "NVDA", side: "buy", type: "market", qty: "10" });
    const bid = (await market.snapshots(["NVDA"])).NVDA?.bid ?? 0;
    const { low } = await range("NVDA", at(WED, 10, 5), at(WED, 15));
    const stop = (low + 0.02).toFixed(2);
    expect(Number(stop)).toBeLessThan(bid); // precondition: not triggered at 10:00

    const placed = await engine.place(userId, {
      symbol: "NVDA",
      side: "sell",
      type: "stop",
      stopPrice: stop,
      qty: "10",
    });
    expect(placed.status).toBe("open");
    now = at(WED, 15);
    await engine.tick();
    const filled = await order(placed.id);
    expect(filled.status).toBe("filled");
    expect(Number(filled.avgFillPrice)).toBeLessThanOrEqual(Number(stop));
    await expectBalanced();
  });

  it("moves a trailing stop's mark up only, and keeps the trigger below it", async () => {
    await engine.place(userId, { symbol: "AAPL", side: "buy", type: "market", qty: "5" });
    const placed = await engine.place(userId, {
      symbol: "AAPL",
      side: "sell",
      type: "trailing_stop",
      trailPercent: "50",
      qty: "5",
      tif: "gtc",
    });
    const start = Number(placed.watermark);
    expect(Number(placed.stopPrice)).toBeCloseTo(start * 0.5, 2);
    now = at(WED, 15);
    await engine.tick();
    const later = await order(placed.id);
    expect(later.status).toBe("open"); // a 50% trail won't trigger in one day
    expect(Number(later.watermark)).toBeGreaterThanOrEqual(start);
    expect(Number(later.stopPrice)).toBeCloseTo(Number(later.watermark) * 0.5, 2);
  });

  it("runs a bracket: entry fills, exits start working, one exit cancels the other", async () => {
    const { high } = await range("MSFT", at(WED, 10, 5), at(WED, 15));
    const ask = (await market.snapshots(["MSFT"])).MSFT?.ask ?? 0;
    const tp = (high - 0.02).toFixed(2);
    expect(Number(tp)).toBeGreaterThan(ask); // precondition: take-profit above entry
    const sl = (ask * 0.5).toFixed(2);

    const entry = await engine.place(userId, {
      symbol: "MSFT",
      side: "buy",
      type: "market",
      qty: "4",
      orderClass: "bracket",
      takeProfit: { limitPrice: tp },
      stopLoss: { stopPrice: sl },
    });
    expect(entry.status).toBe("filled");
    expect(entry.legs?.map((l) => [l.type, l.status])).toEqual([
      ["limit", "open"],
      ["stop", "open"],
    ]);

    now = at(WED, 15);
    await engine.tick();
    const [takeProfit, stopLoss] = entry.legs ?? [];
    expect((await order(takeProfit?.id ?? "")).status).toBe("filled");
    expect((await order(stopLoss?.id ?? "")).status).toBe("canceled");
    const a = await accountId();
    const [pos] = await database.db
      .select()
      .from(positions)
      .where(and(eq(positions.accountId, a.id), eq(positions.symbol, "MSFT")));
    expect(Number(pos?.qty)).toBe(0);
    await expectBalanced();
  });

  it("holds bracket exits until the entry fills, and cancelling the entry cancels them", async () => {
    const ask = (await market.snapshots(["KO"])).KO?.ask ?? 0;
    const entry = await engine.place(userId, {
      symbol: "KO",
      side: "buy",
      type: "limit",
      limitPrice: (ask * 0.5).toFixed(2),
      qty: "10",
      orderClass: "bracket",
      takeProfit: { limitPrice: (ask * 0.9).toFixed(2) },
      stopLoss: { stopPrice: (ask * 0.4).toFixed(2) },
    });
    expect(entry.status).toBe("open");
    expect(entry.legs?.every((l) => l.status === "held")).toBe(true);
    // Held exits don't commit shares or show as fillable.
    await engine.tick();
    expect((await order(entry.legs?.[0]?.id ?? "")).status).toBe("held");

    await engine.cancel(userId, entry.id);
    for (const leg of entry.legs ?? []) expect((await order(leg.id)).status).toBe("canceled");
  });

  it("validates bracket and OCO prices", async () => {
    const ask = (await market.snapshots(["SPY"])).SPY?.ask ?? 0;
    const bad = await engine.preview(userId, {
      symbol: "SPY",
      side: "buy",
      type: "market",
      qty: "1",
      orderClass: "bracket",
      takeProfit: { limitPrice: (ask * 0.9).toFixed(2) },
      stopLoss: { stopPrice: (ask * 0.8).toFixed(2) },
    });
    expect(bad.error).toMatch(/Take-profit must be above the entry/);
    await expect(
      engine.place(userId, {
        symbol: "SPY",
        side: "sell",
        type: "limit",
        qty: "1",
        orderClass: "oco",
        takeProfit: { limitPrice: (ask * 1.1).toFixed(2) },
        stopLoss: { stopPrice: (ask * 0.9).toFixed(2) },
      }),
    ).rejects.toThrow(/don't have any SPY/);
  });

  it("counts an OCO pair once against the shares you hold", async () => {
    await engine.place(userId, { symbol: "SPY", side: "buy", type: "market", qty: "10" });
    const bid = (await market.snapshots(["SPY"])).SPY?.bid ?? 0;
    const oco = await engine.place(userId, {
      symbol: "SPY",
      side: "sell",
      type: "limit",
      qty: "10",
      orderClass: "oco",
      tif: "gtc",
      takeProfit: { limitPrice: (bid * 1.5).toFixed(2) },
      stopLoss: { stopPrice: (bid * 0.5).toFixed(2) },
    });
    expect(oco.legs).toHaveLength(1);
    await expect(
      engine.place(userId, { symbol: "SPY", side: "sell", type: "market", qty: "1" }),
    ).rejects.toThrow(/don't have any SPY shares available/);
    // Cancelling one exit cancels both.
    await engine.cancel(userId, oco.legs?.[0]?.id ?? "");
    expect((await order(oco.id)).status).toBe("canceled");
  });

  it("applies splits and dividends once, using shares held on the ex-date", async () => {
    // Monday: buy 10 AAPL and leave a limit sell open.
    now = at("2026-11-16", 10);
    await engine.place(userId, { symbol: "AAPL", side: "buy", type: "market", qty: "10" });
    const sell = await engine.place(userId, {
      symbol: "AAPL",
      side: "sell",
      type: "limit",
      limitPrice: "9999.00",
      qty: "4",
      tif: "gtc",
    });
    const a = await accountId();
    const [before] = await database.db
      .select()
      .from(positions)
      .where(and(eq(positions.accountId, a.id), eq(positions.symbol, "AAPL")));

    provider.actions = [
      {
        id: "div-1",
        kind: "dividend",
        symbol: "AAPL",
        exDate: "2026-11-17",
        payableDate: WED,
        rate: 0.25,
      },
      { id: "split-1", kind: "split", symbol: "AAPL", exDate: WED, newRate: 2, oldRate: 1 },
    ];
    now = at(WED, 9);
    expect(await applyCorporateActions(database.db, market, now)).toBe(2);
    expect(await applyCorporateActions(database.db, market, now)).toBe(0); // idempotent

    const [after] = await database.db
      .select()
      .from(positions)
      .where(and(eq(positions.accountId, a.id), eq(positions.symbol, "AAPL")));
    expect(after?.qty).toBe("20.000000");
    expect(Number(after?.avgCost)).toBeCloseTo(Number(before?.avgCost) / 2, 4);
    const adjusted = await order(sell.id);
    expect(adjusted.qty).toBe("8.000000");
    expect(adjusted.limitPrice).toBe("4999.5000");

    const [div] = await database.db
      .select()
      .from(ledgerEntries)
      .where(and(eq(ledgerEntries.accountId, a.id), eq(ledgerEntries.kind, "dividend")));
    expect(div?.amount).toBe("2.50"); // 10 shares × $0.25, before the split
    await expectBalanced();
  });

  it("skips dividends for shares bought on or after the ex-date", async () => {
    now = at(WED, 10);
    await engine.place(userId, { symbol: "KO", side: "buy", type: "market", qty: "10" });
    provider.actions = [
      { id: "div-ko", kind: "dividend", symbol: "KO", exDate: WED, payableDate: WED, rate: 0.5 },
    ];
    expect(await applyCorporateActions(database.db, market, at(WED, 17))).toBe(0);
  });
});
