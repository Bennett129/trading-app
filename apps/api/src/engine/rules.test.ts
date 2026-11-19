import type { Snapshot } from "@trading/shared";
import { describe, expect, it } from "vitest";
import * as D from "./decimal.js";
import {
  amountFor,
  applyBuy,
  applySell,
  dayOrderExpiry,
  EMPTY_POSITION,
  limitFillFromBar,
  limitFillFromQuote,
  marketFillPrice,
  qtyForNotional,
  reserveFor,
} from "./rules.js";

const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  symbol: "X",
  price: 100,
  prevClose: 99,
  change: 1,
  changePct: 0.0101,
  open: 99.5,
  high: 101,
  low: 99,
  volume: 1000,
  bid: 99.98,
  ask: 100.02,
  updatedAt: "2026-11-18T15:00:00Z",
  ...over,
});

describe("decimal", () => {
  it("adds and multiplies exactly", () => {
    // The classic float failure: 0.1 + 0.2.
    expect(D.toFixed(D.add(D.dec("0.1"), D.dec("0.2")), 2)).toBe("0.30");
    expect(D.cash(D.mul(D.dec("3.333333"), D.dec("150.25")))).toBe("500.83");
    expect(D.cash(D.mul(D.dec("0.005"), D.dec("1")))).toBe("0.01"); // half away from zero
    expect(D.cash(D.mul(D.dec("-0.005"), D.dec("1")))).toBe("-0.01");
  });

  it("divides and truncates", () => {
    expect(D.qty(D.floor(D.div(D.dec("100"), D.dec("3")), 6))).toBe("33.333333");
    expect(D.qty(D.floor(D.dec("2.9999999"), 0))).toBe("2.000000");
    expect(() => D.div(D.dec("1"), D.ZERO)).toThrow();
  });

  it("parses numbers and rejects junk", () => {
    expect(D.price(D.dec(123.4567))).toBe("123.4567");
    expect(() => D.dec("1e5")).toThrow();
    expect(() => D.dec("abc")).toThrow();
  });
});

describe("fill prices", () => {
  it("buys at the ask and sells at the bid", () => {
    expect(marketFillPrice("buy", snap())).toEqual({ price: D.dec("100.02"), source: "ask" });
    expect(marketFillPrice("sell", snap())).toEqual({ price: D.dec("99.98"), source: "bid" });
  });

  it("falls back to the last trade when the quote is missing or implausible", () => {
    expect(marketFillPrice("buy", snap({ ask: null }))?.source).toBe("trade");
    expect(marketFillPrice("buy", snap({ ask: 140 }))).toEqual({
      price: D.dec("100"),
      source: "trade",
    });
    expect(marketFillPrice("buy", snap({ price: 0 }))).toBeNull();
  });

  it("fills limits only when the market reaches them", () => {
    expect(limitFillFromQuote("buy", D.dec("100"), snap())).toBeNull(); // ask 100.02 > 100
    expect(limitFillFromQuote("buy", D.dec("100.05"), snap())?.price).toEqual(D.dec("100.02"));
    expect(limitFillFromQuote("sell", D.dec("100"), snap())).toBeNull(); // bid 99.98 < 100
    expect(limitFillFromQuote("sell", D.dec("99.9"), snap())?.price).toEqual(D.dec("99.98"));
  });

  it("catches crossings inside a bar, and gaps fill at the open", () => {
    const bar = { t: 0, o: 101, h: 102, l: 98, c: 101.5, v: 10 };
    expect(limitFillFromBar("buy", D.dec("99"), bar)).toEqual({
      price: D.dec("99"),
      source: "bar",
    });
    expect(limitFillFromBar("buy", D.dec("97"), bar)).toBeNull();
    expect(limitFillFromBar("sell", D.dec("101.5"), bar)?.price).toEqual(D.dec("101.5"));
    // Gap: bar opens below a buy limit → fills at the (better) open.
    expect(limitFillFromBar("buy", D.dec("105"), bar)?.price).toEqual(D.dec("101"));
    // Gap: bar opens above a sell limit → fills at the open.
    expect(limitFillFromBar("sell", D.dec("100"), bar)?.price).toEqual(D.dec("101"));
  });
});

describe("positions", () => {
  it("averages cost on buys and realises P&L on sells", () => {
    let p = applyBuy(EMPTY_POSITION, D.dec("10"), D.dec("100"));
    p = applyBuy(p, D.dec("10"), D.dec("110"));
    expect(D.toFixed(p.avgCost, 2)).toBe("105.00");
    p = applySell(p, D.dec("5"), D.dec("120"));
    expect(D.qty(p.qty)).toBe("15.000000");
    expect(D.cash(p.realizedPnl)).toBe("75.00");
    expect(D.toFixed(p.avgCost, 2)).toBe("105.00");
    p = applySell(p, D.dec("15"), D.dec("100"));
    expect(D.isZero(p.qty)).toBe(true);
    expect(D.cash(p.realizedPnl)).toBe("0.00"); // +75 then −75
    expect(() => applySell(p, D.dec("1"), D.dec("1"))).toThrow();
  });

  it("converts dollars to shares without overspending", () => {
    const q = qtyForNotional(D.dec("1000"), D.dec("333.33"), true);
    expect(D.qty(q)).toBe("3.000030");
    expect(D.cmp(amountFor(q, D.dec("333.33")), D.dec("1000"))).toBeLessThanOrEqual(0);
    expect(D.qty(qtyForNotional(D.dec("1000"), D.dec("333.33"), false))).toBe("3.000000");
  });

  it("reserves cash for open buys", () => {
    expect(D.cash(reserveFor("limit", D.dec("10"), null, D.dec("50"), D.dec("60")))).toBe("500.00");
    expect(D.cash(reserveFor("market", D.dec("10"), null, null, D.dec("50")))).toBe("510.00");
    expect(D.cash(reserveFor("market", null, D.dec("250"), null, D.dec("50")))).toBe("250.00");
  });
});

describe("day order expiry", () => {
  it("expires at today's close, or the next weekday's", () => {
    expect(dayOrderExpiry(new Date("2026-11-18T15:00:00Z")).toISOString()).toBe(
      "2026-11-18T21:00:00.000Z",
    );
    // After the close on Friday → Monday's close.
    expect(dayOrderExpiry(new Date("2026-11-20T22:00:00Z")).toISOString()).toBe(
      "2026-11-23T21:00:00.000Z",
    );
    // Saturday → Monday.
    expect(dayOrderExpiry(new Date("2026-11-21T15:00:00Z")).toISOString()).toBe(
      "2026-11-23T21:00:00.000Z",
    );
  });

  it("skips holidays and uses the 13:00 close on early-close days", () => {
    // Wednesday after the close → Thursday is Thanksgiving → Friday's 13:00 early close.
    expect(dayOrderExpiry(new Date("2026-11-25T22:00:00Z")).toISOString()).toBe(
      "2026-11-27T18:00:00.000Z",
    );
    // Placed on Thanksgiving itself → the same Friday early close.
    expect(dayOrderExpiry(new Date("2026-11-26T15:00:00Z")).toISOString()).toBe(
      "2026-11-27T18:00:00.000Z",
    );
    // Placed on Good Friday → Monday's close.
    expect(dayOrderExpiry(new Date("2026-04-03T15:00:00Z")).toISOString()).toBe(
      "2026-04-06T20:00:00.000Z",
    );
  });
});

describe("stops", () => {
  const bar = { t: 0, o: 100, h: 101, l: 95, c: 96, v: 1 };

  it("triggers on the right side", async () => {
    const { stopTriggered } = await import("./rules.js");
    expect(stopTriggered("sell", D.dec("97"), D.dec("96.5"))).toBe(true);
    expect(stopTriggered("sell", D.dec("97"), D.dec("97.5"))).toBe(false);
    expect(stopTriggered("buy", D.dec("105"), D.dec("105"))).toBe(true);
  });

  it("fills at the stop inside a bar, and at the open on a gap", async () => {
    const { stopFillFromBar } = await import("./rules.js");
    expect(stopFillFromBar("sell", D.dec("97"), bar)?.price).toEqual(D.dec("97"));
    // Opens at 100, below a 102 sell stop: the gap fills at the open (worse than the stop).
    expect(stopFillFromBar("sell", D.dec("102"), bar)?.price).toEqual(D.dec("100"));
    expect(stopFillFromBar("sell", D.dec("94"), bar)).toBeNull();
    expect(stopFillFromBar("buy", D.dec("101"), bar)?.price).toEqual(D.dec("101"));
    expect(stopFillFromBar("buy", D.dec("99"), bar)?.price).toEqual(D.dec("100"));
  });

  it("trails by percent or amount and only moves one way", async () => {
    const { trailingStopPrice, nextWatermark } = await import("./rules.js");
    const pct = { percent: D.dec("5"), amount: null };
    expect(D.price(trailingStopPrice("sell", D.dec("200"), pct))).toBe("190.0000");
    expect(
      D.price(trailingStopPrice("buy", D.dec("200"), { percent: null, amount: D.dec("3") })),
    ).toBe("203.0000");
    let hwm = D.dec("200");
    hwm = nextWatermark("sell", hwm, D.dec("210"));
    hwm = nextWatermark("sell", hwm, D.dec("205"));
    expect(D.price(hwm)).toBe("210.0000");
    expect(D.price(nextWatermark("buy", D.dec("50"), D.dec("48")))).toBe("48.0000");
  });
});
