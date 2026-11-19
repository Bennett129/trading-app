/**
 * Bar replay: a practice account that trades against historical bars, one bar at a time.
 * Pure functions over a JSON-serialisable state, using the live engine's bar fill rules
 * (limitFillFromBar, stopFillFromBar, applyBuy/applySell) so practice fills behave like real ones.
 *
 * Timing rule: an order placed after bar N is first checked against bar N+1. Market orders fill
 * at that bar's open, as if submitted overnight / between bars.
 */
import type { Bar, OrderSide } from "@trading/shared";
import * as D from "../engine/decimal.js";
import {
  amountFor,
  applyBuy,
  applySell,
  EMPTY_POSITION,
  limitFillFromBar,
  type PositionState,
  stopFillFromBar,
} from "../engine/rules.js";

export type ReplayOrderType = "market" | "limit" | "stop";

export interface ReplayOrder {
  id: string;
  side: OrderSide;
  type: ReplayOrderType;
  qty: string;
  limitPrice: string | null;
  stopPrice: string | null;
  /** Index of the last bar visible when it was placed. */
  placedAt: number;
  status: "open" | "filled" | "canceled" | "rejected";
  reason?: string;
}

export interface ReplayFill {
  orderId: string;
  bar: number;
  t: number;
  side: OrderSide;
  qty: string;
  price: string;
  amount: string;
}

export interface ReplayState {
  cursor: number;
  startingCash: string;
  cash: string;
  position: { qty: string; avgCost: string; realizedPnl: string };
  orders: ReplayOrder[];
  fills: ReplayFill[];
  nextId: number;
}

export class ReplayError extends Error {}

const toPos = (p: ReplayState["position"]): PositionState => ({
  qty: D.dec(p.qty),
  avgCost: D.dec(p.avgCost),
  realizedPnl: D.dec(p.realizedPnl),
});
const fromPos = (p: PositionState): ReplayState["position"] => ({
  qty: D.qty(p.qty),
  avgCost: D.price(p.avgCost),
  realizedPnl: D.cash(p.realizedPnl),
});

export function initialState(cursor: number, startingCash: number): ReplayState {
  const cash = D.cash(D.dec(startingCash));
  return {
    cursor,
    startingCash: cash,
    cash,
    position: fromPos(EMPTY_POSITION),
    orders: [],
    fills: [],
    nextId: 1,
  };
}

export interface NewReplayOrder {
  side: OrderSide;
  type: ReplayOrderType;
  qty: string;
  limitPrice?: string;
  stopPrice?: string;
}

export function placeOrder(state: ReplayState, o: NewReplayOrder): ReplayState {
  const qty = D.dec(o.qty);
  if (D.cmp(qty, D.ZERO) <= 0) throw new ReplayError("Quantity must be positive");
  if (o.type === "limit" && !o.limitPrice) throw new ReplayError("Limit orders need a limit price");
  if (o.type === "stop" && !o.stopPrice) throw new ReplayError("Stop orders need a stop price");
  for (const p of [o.limitPrice, o.stopPrice]) {
    if (p != null && D.cmp(D.dec(p), D.ZERO) <= 0) throw new ReplayError("Prices must be positive");
  }
  if (o.side === "sell") {
    const pending = state.orders
      .filter((x) => x.status === "open" && x.side === "sell")
      .reduce((a, x) => D.add(a, D.dec(x.qty)), D.ZERO);
    if (D.cmp(D.add(pending, qty), D.dec(state.position.qty)) > 0) {
      throw new ReplayError("You can only sell shares you hold (no shorting in replay)");
    }
  }
  const order: ReplayOrder = {
    id: `o${state.nextId}`,
    side: o.side,
    type: o.type,
    qty: D.qty(qty),
    limitPrice: o.limitPrice ? D.price(D.dec(o.limitPrice)) : null,
    stopPrice: o.stopPrice ? D.price(D.dec(o.stopPrice)) : null,
    placedAt: state.cursor,
    status: "open",
  };
  return { ...state, orders: [...state.orders, order], nextId: state.nextId + 1 };
}

export function cancelOrder(state: ReplayState, id: string): ReplayState {
  const o = state.orders.find((x) => x.id === id);
  if (!o) throw new ReplayError("No such order");
  if (o.status !== "open") throw new ReplayError("Only open orders can be canceled");
  return {
    ...state,
    orders: state.orders.map((x) => (x.id === id ? { ...x, status: "canceled" } : x)),
  };
}

/** Reveals up to `n` more bars, filling open orders on each one in the order they were placed. */
export function step(state: ReplayState, bars: Bar[], n: number): ReplayState {
  let s = state;
  const last = Math.min(bars.length - 1, state.cursor + n);
  for (let i = state.cursor + 1; i <= last; i++) {
    const bar = bars[i] as Bar;
    let cash = D.dec(s.cash);
    let pos = toPos(s.position);
    const fills: ReplayFill[] = [];
    const orders = s.orders.map((o) => {
      if (o.status !== "open" || o.placedAt >= i) return o;
      const fill =
        o.type === "market"
          ? { price: D.round(D.dec(bar.o), D.PRICE_DP) }
          : o.type === "limit"
            ? limitFillFromBar(o.side, D.dec(o.limitPrice as string), bar)
            : stopFillFromBar(o.side, D.dec(o.stopPrice as string), bar);
      if (!fill) return o;
      const qty = D.dec(o.qty);
      const amount = amountFor(qty, fill.price);
      if (o.side === "buy") {
        if (D.cmp(amount, cash) > 0) {
          return { ...o, status: "rejected" as const, reason: "Not enough cash when it triggered" };
        }
        cash = D.sub(cash, amount);
        pos = applyBuy(pos, qty, fill.price);
      } else {
        if (D.cmp(qty, pos.qty) > 0) {
          return {
            ...o,
            status: "rejected" as const,
            reason: "Not enough shares when it triggered",
          };
        }
        cash = D.add(cash, amount);
        pos = applySell(pos, qty, fill.price);
      }
      fills.push({
        orderId: o.id,
        bar: i,
        t: bar.t,
        side: o.side,
        qty: D.qty(qty),
        price: D.price(fill.price),
        amount: D.cash(amount),
      });
      return { ...o, status: "filled" as const };
    });
    s = {
      ...s,
      cursor: i,
      cash: D.cash(cash),
      position: fromPos(pos),
      orders,
      fills: [...s.fills, ...fills],
    };
  }
  return s;
}

/** Account value at the last visible bar's close. */
export function equityAt(state: ReplayState, bars: Bar[]): number {
  const close = bars[state.cursor]?.c ?? 0;
  return Number(state.cash) + Number(state.position.qty) * close;
}
