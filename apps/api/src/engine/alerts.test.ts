/**
 * Alerts, notifications and order amendments against a real Postgres, with sample prices and a
 * controllable clock. Runs only when TEST_DATABASE_URL is set.
 */
import { lineValueAt, nyTime } from "@trading/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { createDb } from "../db/client.js";
import { notifications, users } from "../db/schema.js";
import { SampleProvider } from "../market/sample.js";
import { MarketService } from "../market/service.js";
import type { Email } from "../notify/email.js";
import { listNotifications, markRead } from "../notify/notifications.js";
import { freshTestDb, TEST_DATABASE_URL } from "../test-db.js";
import { openAccount } from "./accounts.js";
import { AlertService } from "./alerts.js";
import { TradingEngine } from "./trading.js";

const WED = "2026-11-18";
const at = (hh: number, mm = 0) => nyTime(WED, hh, mm);

describe("lineValueAt", () => {
  it("is flat for price alerts and extends trendlines through both points", () => {
    expect(lineValueAt({ kind: "price", price: "100", anchors: null }, 0)).toBe(100);
    const line = {
      kind: "trendline" as const,
      price: null,
      anchors: [
        { t: 1000, price: "10" },
        { t: 2000, price: "20" },
      ],
    };
    expect(lineValueAt(line, 1500)).toBe(15);
    expect(lineValueAt(line, 3000)).toBe(30); // extended to the right
  });
});

describe.skipIf(!TEST_DATABASE_URL)("alerts and notifications (Postgres)", () => {
  let database: ReturnType<typeof createDb>;
  let now = at(10);
  const clock = () => now;
  const market = new MarketService(new SampleProvider(clock), clock);
  const lookahead = new SampleProvider(() => at(16));
  const sent: { to: string; email: Email }[] = [];
  const mailer = {
    sendMagicLink: async () => {},
    send: async (to: string, email: Email) => void sent.push({ to, email }),
  };
  let alerts: AlertService;
  let engine: TradingEngine;
  let userId = "";
  let n = 0;

  beforeAll(async () => {
    database = await freshTestDb();
  });
  afterAll(async () => database?.close());

  beforeEach(async () => {
    now = at(10);
    sent.length = 0;
    userId = `alerts-${++n}`;
    await database.db.insert(users).values({ id: userId, email: `${userId}@example.test` });
    await openAccount(database.db, userId, 100_000);
    // Fresh services per test: their once-a-minute bar checks must not carry over.
    alerts = new AlertService(database.db, market, mailer, "http://localhost:3000", clock);
    engine = new TradingEngine(database.db, market, clock);
  });

  const extremes = async (symbol: string) => {
    const bars = await lookahead.bars(symbol, "5Min", at(10, 5), at(15));
    return { low: Math.min(...bars.map((b) => b.l)), high: Math.max(...bars.map((b) => b.h)) };
  };

  it("infers the direction and fires once on a touch caught by 1-minute bars", async () => {
    const { high } = await extremes("AAPL");
    const price = (await market.snapshots(["AAPL"])).AAPL?.price ?? 0;
    const level = (high - 0.01).toFixed(2);
    expect(Number(level)).toBeGreaterThan(price); // precondition: above the price at 10:00

    const alert = await alerts.create(userId, {
      symbol: "AAPL",
      price: level,
      email: true,
      note: "breakout",
    });
    expect(alert).toMatchObject({ direction: "above", status: "active" });

    now = at(15);
    expect(await alerts.tick()).toBe(1);
    expect(await alerts.tick()).toBe(0); // never twice
    const [fired] = await alerts.list(userId);
    expect(fired?.status).toBe("triggered");

    const inbox = await listNotifications(database.db, userId);
    expect(inbox.unread).toBe(1);
    expect(inbox.notifications[0]).toMatchObject({ kind: "alert", link: "/stocks/AAPL" });
    expect(inbox.notifications[0]?.title).toContain("rose above");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe(`${userId}@example.test`);
    expect(sent[0]?.email.text).toContain("breakout");

    await markRead(database.db, userId, "all", now);
    expect((await listNotifications(database.db, userId)).unread).toBe(0);
  });

  it("re-arms, pauses and deletes", async () => {
    const a = await alerts.create(userId, { symbol: "MSFT", price: "1.00" });
    expect(a.direction).toBe("below");
    const paused = await alerts.update(userId, a.id, { status: "disabled" });
    expect(paused.status).toBe("disabled");
    const moved = await alerts.update(userId, a.id, { status: "active", price: "99999" });
    expect(moved).toMatchObject({ status: "active", direction: "above", price: "99999.0000" });
    await alerts.remove(userId, a.id);
    expect(await alerts.list(userId)).toHaveLength(0);
  });

  it("fires a trendline alert at the line's value for that bar", async () => {
    // A line from far below to far above the price over the day must be crossed downward-to-up.
    const price = (await market.snapshots(["NVDA"])).NVDA?.price ?? 0;
    const t0 = Math.floor(at(9, 30).getTime() / 1000);
    const t1 = Math.floor(at(16).getTime() / 1000);
    const a = await alerts.create(userId, {
      symbol: "NVDA",
      kind: "trendline",
      anchors: [
        { t: t0, price: (price * 0.5).toFixed(2) },
        { t: t1, price: (price * 1.5).toFixed(2) },
      ],
    });
    // At 10:00 the line is below the price, so it fires when the price falls to (or under) it.
    expect(a.direction).toBe("below");
    now = at(15, 59);
    expect(await alerts.tick()).toBe(1);
  });

  it("ignores close-trigger alerts until a bar closes beyond the line", async () => {
    await alerts.create(userId, { symbol: "KO", price: "0.50", trigger: "close" });
    now = at(15);
    expect(await alerts.tick()).toBe(0);
  });

  it("writes notifications for fills and expiries", async () => {
    await engine.place(userId, { symbol: "SPY", side: "buy", type: "market", qty: "1" });
    await engine.place(userId, {
      symbol: "SPY",
      side: "buy",
      type: "limit",
      qty: "1",
      limitPrice: "1.00",
    });
    now = at(16, 1);
    await engine.tick();
    const rows = await database.db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, userId));
    expect(rows.map((r) => r.kind).sort()).toEqual(["fill", "order"]);
    expect(rows.find((r) => r.kind === "fill")?.title).toMatch(/^Bought 1 SPY at \$/);
  });

  it("amends a limit order and re-checks buying power", async () => {
    const order = await engine.place(userId, {
      symbol: "AAPL",
      side: "buy",
      type: "limit",
      qty: "10",
      limitPrice: "1.00",
    });
    const moved = await engine.amend(userId, order.id, { limitPrice: "2.50" });
    expect(moved.limitPrice).toBe("2.5000");
    expect((await engine.portfolio(userId)).buyingPower).toBe("99975.00");
    await expect(engine.amend(userId, order.id, { limitPrice: "20000" })).rejects.toThrow(
      /buying power/,
    );
    await expect(engine.amend(userId, order.id, { stopPrice: "5" })).rejects.toThrow(
      /no stop price/,
    );
  });
});
