/**
 * Engine against a real Postgres, with sample prices and a controllable clock.
 * Runs only when TEST_DATABASE_URL is set.
 */
import { nyTime } from "@trading/shared";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { createDb } from "../db/client.js";
import { fills, ledgerEntries, orders, paperAccounts, positions, users } from "../db/schema.js";
import { SampleProvider } from "../market/sample.js";
import { MarketService } from "../market/service.js";
import { freshTestDb, TEST_DATABASE_URL } from "../test-db.js";
import { openAccount, resetAccount } from "./accounts.js";
import { OrderRejectedError, TradingEngine } from "./trading.js";

// Wednesday 2026-11-18 in New York.
const at = (hh: number, mm = 0) => nyTime("2026-11-18", hh, mm);

describe.skipIf(!TEST_DATABASE_URL)("trading engine (Postgres)", () => {
  let database: ReturnType<typeof createDb>;
  let now = at(10);
  const clock = () => now;
  const market = new MarketService(new SampleProvider(clock), clock);
  let engine: TradingEngine;
  let userId = "";
  let n = 0;

  beforeAll(async () => {
    database = await freshTestDb();
    engine = new TradingEngine(database.db, market, clock);
  });
  afterAll(async () => database?.close());

  // Each test gets its own user and a $100k account.
  beforeEach(async () => {
    now = at(10);
    userId = `user-${++n}`;
    await database.db.insert(users).values({ id: userId, email: `${userId}@example.test` });
    await openAccount(database.db, userId, 100_000);
  });

  const account = async () => {
    const [a] = await database.db
      .select()
      .from(paperAccounts)
      .where(sql`${paperAccounts.userId} = ${userId} and ${paperAccounts.status} = 'active'`);
    if (!a) throw new Error("no account");
    return a;
  };

  /** cash == Σ ledger, and each position == Σ buys − Σ sells. */
  const expectBalanced = async () => {
    const a = await account();
    const [ledger] = await database.db
      .select({ total: sql<string>`sum(${ledgerEntries.amount})` })
      .from(ledgerEntries)
      .where(eq(ledgerEntries.accountId, a.id));
    expect(ledger?.total).toBe(a.cash);
    const pos = await database.db.select().from(positions).where(eq(positions.accountId, a.id));
    for (const p of pos) {
      const [net] = await database.db
        .select({
          q: sql<string>`sum(case when ${fills.side} = 'buy' then ${fills.qty} else -${fills.qty} end)`,
        })
        .from(fills)
        .where(sql`${fills.accountId} = ${a.id} and ${fills.symbol} = ${p.symbol}`);
      expect(Number(net?.q)).toBeCloseTo(Number(p.qty), 6);
    }
    expect(Number(a.cash)).toBeGreaterThanOrEqual(0);
  };

  it("fills a market buy at the ask while the market is open", async () => {
    const quote = (await market.snapshots(["AAPL"])).AAPL;
    const order = await engine.place(userId, {
      symbol: "AAPL",
      side: "buy",
      type: "market",
      qty: "10",
    });
    expect(order.status).toBe("filled");
    expect(order.avgFillPrice).toBe(quote?.ask?.toFixed(4));
    const a = await account();
    expect(Number(a.cash)).toBeCloseTo(100_000 - 10 * (quote?.ask ?? 0), 2);
    await expectBalanced();
  });

  it("buys fractional shares by dollar amount", async () => {
    const order = await engine.place(userId, {
      symbol: "MSFT",
      side: "buy",
      type: "market",
      notional: "1000",
    });
    expect(order.status).toBe("filled");
    expect(Number(order.qty)).toBeGreaterThan(0);
    expect(Number(order.qty) * Number(order.avgFillPrice)).toBeLessThanOrEqual(1000);
    expect(Number(order.qty) * Number(order.avgFillPrice)).toBeGreaterThan(999);
    await expectBalanced();
  });

  it("rejects orders beyond buying power, and selling shares you don't have", async () => {
    await expect(
      engine.place(userId, { symbol: "AAPL", side: "buy", type: "market", notional: "100001" }),
    ).rejects.toThrow(/buying power/);
    await expect(
      engine.place(userId, { symbol: "AAPL", side: "sell", type: "market", qty: "1" }),
    ).rejects.toThrow(/don't have any AAPL/);
    await expect(
      engine.place(userId, { symbol: "NOPE", side: "buy", type: "market", qty: "1" }),
    ).rejects.toBeInstanceOf(OrderRejectedError);
    const preview = await engine.preview(userId, {
      symbol: "AAPL",
      side: "buy",
      type: "market",
      notional: "100001",
    });
    expect(preview.error).toMatch(/buying power/);
  });

  it("reserves buying power for open limit buys and releases it on cancel", async () => {
    const price = (await market.snapshots(["AAPL"])).AAPL?.price ?? 0;
    const limit = (Math.floor(price * 0.5 * 100) / 100).toFixed(2);
    const order = await engine.place(userId, {
      symbol: "AAPL",
      side: "buy",
      type: "limit",
      qty: "100",
      limitPrice: limit,
    });
    expect(order.status).toBe("open");
    let p = await engine.portfolio(userId);
    expect(Number(p.buyingPower)).toBeCloseTo(100_000 - 100 * Number(limit), 2);
    await engine.cancel(userId, order.id);
    p = await engine.portfolio(userId);
    expect(p.buyingPower).toBe("100000.00");
    await expect(engine.cancel(userId, order.id)).rejects.toThrow(/already canceled/);
  });

  it("fills a limit order from 1-minute bars when the price dips between polls", async () => {
    // Find the lowest low between 10:00 and 12:00 and set the limit just above it.
    // Look ahead with a provider whose clock is already at noon (the engine's is still at 10:00).
    const future = new SampleProvider(() => at(12));
    const bars = await future.bars("NVDA", "5Min", at(10), at(12));
    const low = Math.min(...bars.map((b) => b.l));
    const ask = (await market.snapshots(["NVDA"])).NVDA?.ask ?? 0;
    const limit = (low + 0.01).toFixed(2);
    expect(Number(limit)).toBeLessThan(ask); // precondition: not marketable at 10:00

    const order = await engine.place(userId, {
      symbol: "NVDA",
      side: "buy",
      type: "limit",
      qty: "5",
      limitPrice: limit,
    });
    expect(order.status).toBe("open");
    now = at(12);
    const { filled } = await engine.tick();
    expect(filled).toBeGreaterThanOrEqual(1);
    const [row] = await database.db.select().from(orders).where(eq(orders.id, order.id));
    expect(row?.status).toBe("filled");
    expect(Number(row?.avgFillPrice)).toBeLessThanOrEqual(Number(limit));
    await expectBalanced();
  });

  it("queues market orders placed while closed and fills them at the open", async () => {
    now = at(8);
    const order = await engine.place(userId, {
      symbol: "SPY",
      side: "buy",
      type: "market",
      qty: "2",
    });
    expect(order.status).toBe("open");
    await engine.tick();
    expect((await engine.listOrders(userId, { status: "open" })).length).toBe(1);
    now = at(9, 31);
    await engine.tick();
    const [filled] = await engine.listOrders(userId, { status: "closed" });
    expect(filled?.status).toBe("filled");
    await expectBalanced();
  });

  it("expires day orders at the close", async () => {
    const order = await engine.place(userId, {
      symbol: "KO",
      side: "buy",
      type: "limit",
      qty: "1",
      limitPrice: "1.00",
    });
    now = at(16, 1);
    const { expired } = await engine.tick();
    expect(expired).toBeGreaterThanOrEqual(1);
    const [row] = await engine.listOrders(userId, {});
    expect(row).toMatchObject({ id: order.id, status: "expired" });
    expect((await engine.portfolio(userId)).buyingPower).toBe("100000.00");
  });

  it("sells part of a position and realises P&L", async () => {
    await engine.place(userId, { symbol: "TSLA", side: "buy", type: "market", qty: "10" });
    now = at(15);
    await engine.place(userId, { symbol: "TSLA", side: "sell", type: "market", qty: "4" });
    await expect(
      engine.place(userId, { symbol: "TSLA", side: "sell", type: "market", qty: "7" }),
    ).rejects.toThrow(/at most 6 shares/);
    const p = await engine.portfolio(userId);
    const tsla = p.positions.find((x) => x.symbol === "TSLA");
    expect(tsla?.qty).toBe("6.000000");
    const [fBuy, fSell] = (await engine.listFills(userId, {})).reverse();
    const expected = 4 * (Number(fSell?.price) - Number(fBuy?.price));
    expect(Number(tsla?.realizedPnl)).toBeCloseTo(expected, 2);
    expect(p.equity).toBeCloseTo(Number(p.cash) + (tsla?.marketValue ?? 0), 6);
    await expectBalanced();
  });

  it("does not place the same client order twice", async () => {
    const body = {
      symbol: "AAPL",
      side: "buy",
      type: "market",
      qty: "1",
      clientOrderId: "ticket-abc-123",
    } as const;
    const a = await engine.place(userId, body);
    const b = await engine.place(userId, body);
    expect(b.id).toBe(a.id);
    expect(await engine.listFills(userId, {})).toHaveLength(1);
  });

  it("cancels open orders when the account is reset", async () => {
    await engine.place(userId, {
      symbol: "KO",
      side: "buy",
      type: "limit",
      qty: "1",
      limitPrice: "1.00",
    });
    await resetAccount(database.db, userId, 5_000);
    const old = await database.db.select().from(orders).where(eq(orders.symbol, "KO"));
    expect(old.every((o) => o.status !== "open")).toBe(true);
    expect((await engine.portfolio(userId)).cash).toBe("5000.00");
  });

  it("records equity snapshots and serves an equity curve", async () => {
    await engine.place(userId, { symbol: "AAPL", side: "buy", type: "market", qty: "10" });
    await engine.recordEquity(now, "intraday");
    const curve = await engine.equity(userId, "1D");
    expect(curve.points.length).toBeGreaterThanOrEqual(2);
    expect(curve.points.at(-1)?.equity).toBeGreaterThan(90_000);
  });
});
