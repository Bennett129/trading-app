/**
 * Pure fill and position rules. No I/O, so they are unit-tested directly and shared by live
 * trading and (later) bar replay. See PLAN.md §4.2 for the rules in plain words.
 */
import {
  addDays,
  type Bar,
  isWeekend,
  nyParts,
  nyTime,
  type OrderSide,
  type Snapshot,
} from "@trading/shared";
import {
  add,
  CASH_DP,
  cmp,
  type Dec,
  dec,
  div,
  floor,
  isZero,
  max,
  min,
  mul,
  PRICE_DP,
  QTY_DP,
  round,
  sub,
  ZERO,
} from "./decimal.js";

export type PriceSource = "ask" | "bid" | "trade" | "bar";
export interface FillPrice {
  price: Dec;
  source: PriceSource;
}

/** Quotes further than this from the last trade are treated as stale/odd and ignored. */
const MAX_QUOTE_DEVIATION = 0.02;

/**
 * Market orders: buys pay the ask, sells receive the bid. IEX quotes can be thin, so a missing
 * or implausible quote falls back to the last trade.
 */
export function marketFillPrice(side: OrderSide, snap: Snapshot): FillPrice | null {
  const last = snap.price;
  if (!(last > 0)) return null;
  const quote = side === "buy" ? snap.ask : snap.bid;
  if (quote && quote > 0 && Math.abs(quote - last) / last <= MAX_QUOTE_DEVIATION) {
    return { price: round(dec(quote), PRICE_DP), source: side === "buy" ? "ask" : "bid" };
  }
  return { price: round(dec(last), PRICE_DP), source: "trade" };
}

/**
 * Limit orders against the live price: a buy fills when the market is at or below the limit
 * (at the better market price), a sell at or above it.
 */
export function limitFillFromQuote(side: OrderSide, limit: Dec, snap: Snapshot): FillPrice | null {
  const mkt = marketFillPrice(side, snap);
  if (!mkt) return null;
  if (side === "buy" ? cmp(mkt.price, limit) <= 0 : cmp(mkt.price, limit) >= 0) return mkt;
  return null;
}

/**
 * Limit orders against a 1-minute bar, so brief crossings between polls aren't missed.
 * A bar that opens through the limit (a gap) fills at the open, which is better than the limit.
 */
export function limitFillFromBar(side: OrderSide, limit: Dec, bar: Bar): FillPrice | null {
  const open = dec(bar.o);
  if (side === "buy") {
    if (cmp(dec(bar.l), limit) > 0) return null;
    return { price: round(min(limit, open), PRICE_DP), source: "bar" };
  }
  if (cmp(dec(bar.h), limit) < 0) return null;
  return { price: round(max(limit, open), PRICE_DP), source: "bar" };
}

/** Cash for `qty` shares at `price`, rounded to cents. */
export const amountFor = (qty: Dec, price: Dec) => round(mul(qty, price), CASH_DP);

/** Shares a dollar amount buys, truncated to the asset's precision. */
export function qtyForNotional(notional: Dec, price: Dec, fractionable: boolean): Dec {
  return floor(div(notional, price), fractionable ? QTY_DP : 0);
}

export interface PositionState {
  qty: Dec;
  avgCost: Dec;
  realizedPnl: Dec;
}

export const EMPTY_POSITION: PositionState = { qty: ZERO, avgCost: ZERO, realizedPnl: ZERO };

/** Buying adds to the position at a volume-weighted average cost. */
export function applyBuy(pos: PositionState, qty: Dec, price: Dec): PositionState {
  const total = add(pos.qty, qty);
  const cost = add(mul(pos.qty, pos.avgCost), mul(qty, price));
  return { qty: total, avgCost: round(div(cost, total), 6), realizedPnl: pos.realizedPnl };
}

/** Selling realises (price - avg cost) per share; the average cost of what's left is unchanged. */
export function applySell(pos: PositionState, qty: Dec, price: Dec): PositionState {
  if (cmp(qty, pos.qty) > 0) throw new Error("cannot sell more than the position");
  const remaining = sub(pos.qty, qty);
  const realized = round(mul(qty, sub(price, pos.avgCost)), CASH_DP);
  return {
    qty: remaining,
    avgCost: isZero(remaining) ? ZERO : pos.avgCost,
    realizedPnl: add(pos.realizedPnl, realized),
  };
}

/**
 * When a day order expires: the close (16:00 ET) of the current session, or of the next weekday
 * session if placed after the close. Exchange holidays are not modelled yet.
 */
export function dayOrderExpiry(now: Date): Date {
  let date = nyParts(now).date;
  const close = nyTime(date, 16);
  if (isWeekend(date) || now.getTime() >= close.getTime()) {
    do date = addDays(date, 1);
    while (isWeekend(date));
  }
  return nyTime(date, 16);
}

/** Cash held for an open buy: limit × qty, or the estimate plus a 2% buffer for market orders. */
export function reserveFor(
  type: "market" | "limit",
  qty: Dec | null,
  notional: Dec | null,
  limit: Dec | null,
  estPrice: Dec,
): Dec {
  if (notional) return notional;
  if (!qty) return ZERO;
  if (type === "limit" && limit) return amountFor(qty, limit);
  return amountFor(qty, mul(estPrice, dec("1.02")));
}
