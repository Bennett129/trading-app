import {
  type AmendOrder,
  amendOrderSchema,
  type Bar,
  type EquityRange,
  type Fill,
  isTradingDay,
  normalizeSymbol,
  nyParts,
  nyTime,
  type Order,
  type OrderPreview,
  type PlaceOrder,
  type Portfolio,
  type Position,
  placeOrderSchema,
  type Snapshot,
  SYMBOL_RE,
} from "@trading/shared";
import { and, asc, desc, eq, gte, inArray, lte, ne, notInArray, or, sql } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db/client.js";
import {
  equitySnapshots,
  fills,
  ledgerEntries,
  orders,
  paperAccounts,
  positions,
} from "../db/schema.js";
import type { MarketService } from "../market/service.js";
import { notify } from "../notify/notifications.js";
import { getActiveAccount } from "./accounts.js";
import { applyCorporateActions } from "./corporate-actions.js";
import * as D from "./decimal.js";
import {
  amountFor,
  applyBuy,
  applySell,
  dayOrderExpiry,
  EMPTY_POSITION,
  type FillPrice,
  limitFillFromBar,
  limitFillFromQuote,
  marketFillPrice,
  nextWatermark,
  qtyForNotional,
  sessionCloseAt,
  stopFillFromBar,
  stopTouchedByBar,
  stopTriggered,
  type Trail,
  trailingStopPrice,
} from "./rules.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type OrderRow = typeof orders.$inferSelect;
type NewOrder = typeof orders.$inferInsert;

/** A user-facing reason the order can't be placed (HTTP 422). */
export class OrderRejectedError extends Error {}
export class NotFoundError extends Error {}

const TICK_MS = 10_000;
const BAR_CHECK_MS = 60_000;
const INTRADAY_SNAPSHOT_MS = 5 * 60_000;
const CORPORATE_ACTIONS_MS = 60 * 60_000;
/** Orders that are still alive: working (open) or waiting for a bracket entry (held). */
const LIVE = ["open", "held"] as const;

const toBaseDto = (o: OrderRow) => ({
  id: o.id,
  symbol: o.symbol,
  side: o.side,
  type: o.type,
  orderClass: o.orderClass,
  tif: o.tif,
  qty: o.qty,
  notional: o.notional,
  limitPrice: o.limitPrice,
  stopPrice: o.stopPrice,
  trailPercent: o.trailPercent,
  trailPrice: o.trailPrice,
  watermark: o.watermark,
  parentId: o.parentId,
  ocoGroup: o.ocoGroup,
  status: o.status,
  filledQty: o.filledQty,
  avgFillPrice: o.avgFillPrice,
  rejectReason: o.rejectReason,
  createdAt: o.createdAt.toISOString(),
  triggeredAt: o.triggeredAt?.toISOString() ?? null,
  filledAt: o.filledAt?.toISOString() ?? null,
  closedAt: o.closedAt?.toISOString() ?? null,
  expiresAt: o.expiresAt?.toISOString() ?? null,
});

const toOrderDto = (o: OrderRow, legs?: OrderRow[]): Order => ({
  ...toBaseDto(o),
  ...(legs?.length ? { legs: legs.map(toBaseDto) } : {}),
});

const optDec = (s: string | null | undefined) => (s == null ? null : D.dec(s));
const trailOf = (o: Pick<OrderRow, "trailPercent" | "trailPrice">): Trail => ({
  percent: optDec(o.trailPercent),
  amount: optDec(o.trailPrice),
});
const fmtQty = (q: D.Dec) => D.qty(q).replace(/\.?0+$/, "");

/** What one price check decided for an order: a fill, and/or fields to persist. */
interface Decision {
  fill?: FillPrice | null;
  patch?: Partial<NewOrder>;
}

export class TradingEngine {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private lastBarCheck = 0;
  private lastIntradaySnapshot = 0;
  private lastCloseSnapshotDate = "";
  private lastCorporateActions = 0;
  private lastCorporateActionsDate = "";
  /**
   * What the last look at the orders table found; null means "look again". Lets an idle tick skip
   * the database, so a scale-to-zero Postgres can sleep. Relies on the API being one process.
   */
  private openOrders: { any: boolean; nextExpiry: number | null } | null = null;
  private ordersVersion = 0;

  constructor(
    private readonly db: Db,
    private readonly market: MarketService,
    private readonly clock: () => Date = () => new Date(),
    private readonly log?: FastifyBaseLogger,
  ) {}

  // -------------------------------------------------------------------------------------------
  // Account helpers
  // -------------------------------------------------------------------------------------------

  private async accountFor(userId: string) {
    const account = await getActiveAccount(this.db, userId);
    if (!account) throw new NotFoundError("no active paper account");
    return account;
  }

  /** Cash held by open buy orders, optionally excluding one order. */
  private async reservedCash(tx: Db | Tx, accountId: string, excludeOrderId?: string) {
    const [row] = await tx
      .select({ total: sql<string>`coalesce(sum(${orders.reservedCash}), 0)` })
      .from(orders)
      .where(
        and(
          eq(orders.accountId, accountId),
          eq(orders.status, "open"),
          excludeOrderId ? ne(orders.id, excludeOrderId) : undefined,
        ),
      );
    return D.dec(row?.total ?? "0");
  }

  /**
   * Shares committed to working sell orders. Orders in one OCO group sell the same shares, so a
   * group counts once (its largest leg).
   */
  private async pendingSellQty(tx: Db | Tx, accountId: string, symbol: string) {
    const rows = await tx
      .select({ qty: orders.qty, group: orders.ocoGroup })
      .from(orders)
      .where(
        and(
          eq(orders.accountId, accountId),
          eq(orders.symbol, symbol),
          eq(orders.side, "sell"),
          eq(orders.status, "open"),
        ),
      );
    let total = D.ZERO;
    const groups = new Map<string, D.Dec>();
    for (const r of rows) {
      const q = optDec(r.qty) ?? D.ZERO;
      if (r.group) groups.set(r.group, D.max(groups.get(r.group) ?? D.ZERO, q));
      else total = D.add(total, q);
    }
    for (const q of groups.values()) total = D.add(total, q);
    return total;
  }

  private async position(tx: Db | Tx, accountId: string, symbol: string) {
    const [row] = await tx
      .select()
      .from(positions)
      .where(and(eq(positions.accountId, accountId), eq(positions.symbol, symbol)));
    return row ?? null;
  }

  // -------------------------------------------------------------------------------------------
  // Validation and placement
  // -------------------------------------------------------------------------------------------

  /**
   * Validates an order and works out what it would cost. Shared by preview and place, so the
   * ticket shows exactly the error the submit would return.
   */
  private async evaluate(
    tx: Db | Tx,
    account: typeof paperAccounts.$inferSelect,
    input: PlaceOrder,
  ) {
    const parsed = placeOrderSchema.safeParse(input);
    if (!parsed.success) {
      throw new OrderRejectedError(parsed.error.issues[0]?.message ?? "Invalid order");
    }
    const o = parsed.data;
    const symbol = normalizeSymbol(o.symbol);
    const asset = SYMBOL_RE.test(symbol) ? await this.market.asset(symbol) : null;
    if (!asset) throw new OrderRejectedError(`Unknown symbol ${symbol}`);
    if (!asset.tradable) throw new OrderRejectedError(`${symbol} is not tradable`);

    const status = await this.market.status();
    const marketOpen = status.session === "open";
    const snap: Snapshot | undefined = (await this.market.snapshots([symbol]))[symbol];
    const last = snap && snap.price > 0 ? D.round(D.dec(snap.price), D.PRICE_DP) : null;
    const mkt = snap ? marketFillPrice(o.side, snap) : null;
    const limit = optDec(o.limitPrice);
    const stop = optDec(o.stopPrice);
    const trail: Trail = { percent: optDec(o.trailPercent), amount: optDec(o.trailPrice) };
    const tp = o.takeProfit ? D.dec(o.takeProfit.limitPrice) : null;
    const sl = o.stopLoss ? D.dec(o.stopLoss.stopPrice) : null;
    const slLimit = o.stopLoss?.limitPrice ? D.dec(o.stopLoss.limitPrice) : null;

    // The price each type is expected to fill at (worst case for limits).
    let estPrice: D.Dec | null = null;
    let watermark: D.Dec | null = null;
    let trailStop: D.Dec | null = null;
    if (o.orderClass === "oco") estPrice = tp;
    else if (o.type === "market") estPrice = mkt?.price ?? null;
    else if (o.type === "limit" || o.type === "stop_limit") estPrice = limit;
    else if (o.type === "stop") estPrice = stop;
    else if (o.type === "trailing_stop") {
      if (!last) throw new OrderRejectedError(`No price available for ${symbol} right now`);
      if (trail.amount && o.side === "sell" && D.cmp(trail.amount, last) >= 0) {
        throw new OrderRejectedError("The trail must be smaller than the share price");
      }
      watermark = last;
      trailStop = trailingStopPrice(o.side, last, trail);
      estPrice = trailStop;
    }
    if (!estPrice) throw new OrderRejectedError(`No price available for ${symbol} right now`);

    let qty = optDec(o.qty);
    const notional = optDec(o.notional);
    if (qty && !asset.fractionable && !D.isZero(D.sub(qty, D.floor(qty, 0)))) {
      throw new OrderRejectedError(`${symbol} can only be traded in whole shares`);
    }
    if (qty && D.cmp(qty, D.round(qty, D.QTY_DP)) !== 0) {
      throw new OrderRejectedError("Quantity supports at most 6 decimal places");
    }
    const estQty =
      qty ?? (notional ? qtyForNotional(notional, estPrice, asset.fractionable) : D.ZERO);
    if (D.isZero(estQty)) throw new OrderRejectedError("Amount is too small to buy any shares");
    if (D.cmp(D.mul(estQty, estPrice), D.dec("1")) < 0) {
      throw new OrderRejectedError("Minimum order value is $1");
    }

    // Exit prices must make sense relative to the entry (brackets) or the market (OCO).
    if (o.orderClass === "bracket" && tp && sl) {
      const entry = o.type === "limit" && limit ? limit : (mkt?.price ?? null);
      if (entry && D.cmp(tp, entry) <= 0) {
        throw new OrderRejectedError(
          `Take-profit must be above the entry price ($${D.price(entry)})`,
        );
      }
      if (entry && D.cmp(sl, entry) >= 0) {
        throw new OrderRejectedError(
          `Stop-loss must be below the entry price ($${D.price(entry)})`,
        );
      }
    }
    if (o.orderClass === "oco" && tp && sl && last) {
      if (D.cmp(tp, last) <= 0)
        throw new OrderRejectedError("Take-profit must be above the current price");
      if (D.cmp(sl, last) >= 0)
        throw new OrderRejectedError("Stop-loss must be below the current price");
    }

    const reserved = await this.reservedCash(tx, account.id);
    const buyingPower = D.sub(D.dec(account.cash), reserved);
    const pos = await this.position(tx, account.id, symbol);
    const sellable = D.max(
      D.ZERO,
      D.sub(optDec(pos?.qty) ?? D.ZERO, await this.pendingSellQty(tx, account.id, symbol)),
    );

    let reserve = D.ZERO;
    if (o.side === "buy") {
      // Limits reserve exactly; prices that can move (market, stop, trailing) get a 2% buffer.
      const exact = o.type === "limit" || o.type === "stop_limit";
      reserve = notional ?? amountFor(estQty, exact ? estPrice : D.mul(estPrice, D.dec("1.02")));
      if (D.cmp(reserve, buyingPower) > 0) {
        throw new OrderRejectedError(
          `Not enough buying power: needs $${D.cash(reserve)}, you have $${D.cash(buyingPower)}`,
        );
      }
    } else {
      // Sells are always stored in shares; a dollar sell converts at the current price.
      if (!qty) qty = estQty;
      if (D.cmp(qty, sellable) > 0) {
        throw new OrderRejectedError(
          D.isZero(sellable)
            ? `You don't have any ${symbol} shares available to sell`
            : `You can sell at most ${fmtQty(sellable)} shares`,
        );
      }
    }

    const warnings: string[] = [];
    if (!marketOpen) {
      warnings.push(
        o.type === "market" && o.orderClass !== "oco"
          ? "The market is closed. This order will fill when it next opens, at the opening price."
          : "The market is closed. This order will start working at the next open.",
      );
    }
    if (o.type === "limit" && o.orderClass !== "oco" && mkt && limit && marketOpen) {
      const marketable =
        o.side === "buy" ? D.cmp(mkt.price, limit) <= 0 : D.cmp(mkt.price, limit) >= 0;
      if (marketable) warnings.push("The limit is already reached: this will fill now.");
    }
    if (
      (o.type === "stop" || o.type === "stop_limit") &&
      stop &&
      last &&
      stopTriggered(o.side, stop, last)
    ) {
      warnings.push("The price is already past your stop, so it will trigger right away.");
    }
    if (o.type === "stop" || o.type === "trailing_stop") {
      warnings.push(
        "Once triggered this becomes a market order. A price gap can fill it beyond the stop.",
      );
    }
    if (trailStop) {
      warnings.push(
        `Trigger starts at $${D.price(trailStop)} and ${o.side === "sell" ? "rises with the price" : "falls with the price"}.`,
      );
    }
    if (o.orderClass === "bracket" && tp && sl) {
      warnings.push(
        `After the buy fills, a take-profit at $${D.price(tp)} and a stop-loss at $${D.price(sl)} are placed. When one fills, the other is cancelled.`,
      );
    }
    if (o.orderClass === "oco") warnings.push("When one exit fills, the other is cancelled.");
    if (o.type === "market" && notional && o.side === "buy") {
      warnings.push("Dollar orders buy as many shares as the amount covers at the fill price.");
    }

    return {
      input: o,
      symbol,
      qty,
      notional: o.side === "buy" ? notional : null,
      limit,
      stop,
      trail,
      watermark,
      trailStop,
      tp,
      sl,
      slLimit,
      estPrice,
      estQty,
      reserve,
      buyingPower,
      sellable,
      marketOpen,
      warnings,
    };
  }

  async preview(userId: string, input: PlaceOrder): Promise<OrderPreview> {
    const account = await this.accountFor(userId);
    try {
      const e = await this.evaluate(this.db, account, input);
      return {
        qty: D.qty(e.estQty),
        estPrice: D.price(e.estPrice),
        estAmount: D.cash(amountFor(e.estQty, e.estPrice)),
        buyingPower: D.cash(e.buyingPower),
        sellableQty: D.qty(e.sellable),
        marketOpen: e.marketOpen,
        warnings: e.warnings,
        error: null,
      };
    } catch (err) {
      if (!(err instanceof OrderRejectedError)) throw err;
      const reserved = await this.reservedCash(this.db, account.id);
      return {
        qty: "0",
        estPrice: "0",
        estAmount: "0",
        buyingPower: D.cash(D.sub(D.dec(account.cash), reserved)),
        sellableQty: "0",
        marketOpen: (await this.market.status()).session === "open",
        warnings: [],
        error: err.message,
      };
    }
  }

  async place(userId: string, input: PlaceOrder): Promise<Order> {
    try {
      return await this.placeOrder(userId, input);
    } finally {
      this.ordersChanged();
    }
  }

  private async placeOrder(userId: string, input: PlaceOrder): Promise<Order> {
    const account = await this.accountFor(userId);

    if (input.clientOrderId) {
      const [dupe] = await this.db
        .select()
        .from(orders)
        .where(
          and(eq(orders.accountId, account.id), eq(orders.clientOrderId, input.clientOrderId)),
        );
      if (dupe) return this.orderWithLegs(dupe);
    }

    const now = this.clock();
    const { main, evaluation } = await this.db.transaction(async (tx) => {
      // Lock the account so two orders can't both spend the same buying power.
      const [locked] = await tx
        .select()
        .from(paperAccounts)
        .where(eq(paperAccounts.id, account.id))
        .for("update");
      if (locked?.status !== "active") throw new NotFoundError("no active paper account");
      const e = await this.evaluate(tx, locked, input);
      const o = e.input;
      const qty = e.qty ? D.qty(e.qty) : null;
      const expiresAt = o.tif === "day" ? dayOrderExpiry(now) : null;
      const common = {
        accountId: account.id,
        symbol: e.symbol,
        orderClass: o.orderClass,
        createdAt: now,
        activatedAt: now,
      } satisfies Partial<NewOrder>;

      const insert = async (values: NewOrder) => {
        const [row] = await tx.insert(orders).values(values).returning();
        if (!row) throw new Error("order insert returned no row");
        return row;
      };
      const stopLossLeg = (extra: Partial<NewOrder>): NewOrder => ({
        ...common,
        side: "sell",
        type: e.slLimit ? "stop_limit" : "stop",
        stopPrice: e.sl ? D.price(e.sl) : null,
        limitPrice: e.slLimit ? D.price(e.slLimit) : null,
        ...extra,
      });

      if (o.orderClass === "oco") {
        // Two working sells sharing a group: the take-profit is the "main" order.
        const group = crypto.randomUUID();
        const legBase = { qty, tif: o.tif, expiresAt, ocoGroup: group };
        const main = await insert({
          ...common,
          ...legBase,
          clientOrderId: o.clientOrderId ?? null,
          side: "sell",
          type: "limit",
          limitPrice: e.tp ? D.price(e.tp) : null,
        });
        await insert(stopLossLeg(legBase));
        return { main, evaluation: e };
      }

      const main = await insert({
        ...common,
        clientOrderId: o.clientOrderId ?? null,
        side: o.side,
        type: o.type,
        tif: o.tif,
        qty,
        notional: e.notional ? D.cash(e.notional) : null,
        limitPrice: e.limit ? D.price(e.limit) : null,
        stopPrice: e.trailStop ? D.price(e.trailStop) : e.stop ? D.price(e.stop) : null,
        trailPercent: e.trail.percent ? D.toFixed(e.trail.percent, 4) : null,
        trailPrice: e.trail.amount ? D.price(e.trail.amount) : null,
        watermark: e.watermark ? D.price(e.watermark) : null,
        reservedCash: D.cash(e.reserve),
        expiresAt,
      });

      if (o.orderClass === "bracket") {
        // Exits wait (held) until the entry fills, then work until cancelled.
        const group = crypto.randomUUID();
        const legBase = {
          qty,
          tif: "gtc" as const,
          status: "held" as const,
          parentId: main.id,
          ocoGroup: group,
          activatedAt: null,
        };
        await insert({
          ...common,
          ...legBase,
          side: "sell",
          type: "limit",
          limitPrice: e.tp ? D.price(e.tp) : null,
        });
        await insert(stopLossLeg(legBase));
      }
      return { main, evaluation: e };
    });

    // Anything already fillable fills straight away while the market is open.
    if (evaluation.marketOpen) {
      const snap = (await this.market.snapshots([main.symbol]))[main.symbol];
      if (snap) {
        const working = await this.db
          .select()
          .from(orders)
          .where(
            and(
              eq(orders.status, "open"),
              or(
                eq(orders.id, main.id),
                main.ocoGroup ? eq(orders.ocoGroup, main.ocoGroup) : undefined,
              ),
            ),
          );
        for (const o of working) await this.process(o, snap, now);
      }
    }
    const [fresh] = await this.db.select().from(orders).where(eq(orders.id, main.id));
    return this.orderWithLegs(fresh ?? main);
  }

  /** An order plus the legs created with it (bracket exits, or the other OCO leg). */
  private async orderWithLegs(order: OrderRow): Promise<Order> {
    if (order.orderClass === "simple") return toOrderDto(order);
    const legs = await this.db
      .select()
      .from(orders)
      .where(
        and(
          ne(orders.id, order.id),
          or(
            eq(orders.parentId, order.id),
            order.ocoGroup ? eq(orders.ocoGroup, order.ocoGroup) : undefined,
          ),
        ),
      )
      .orderBy(asc(orders.createdAt));
    return toOrderDto(order, legs);
  }

  /**
   * Cancels a live order together with everything tied to it: a bracket entry takes its waiting
   * exits with it, and cancelling one exit of a pair cancels the other.
   */
  async cancel(userId: string, orderId: string): Promise<Order> {
    const account = await this.accountFor(userId);
    const [order] = await this.db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.accountId, account.id)));
    if (!order) throw new NotFoundError("order not found");
    if (!LIVE.includes(order.status as (typeof LIVE)[number])) {
      throw new OrderRejectedError(`This order is already ${order.status}`);
    }
    const now = this.clock();
    await this.db
      .update(orders)
      .set({ status: "canceled", closedAt: now, reservedCash: "0" })
      .where(
        and(
          eq(orders.accountId, account.id),
          inArray(orders.status, [...LIVE]),
          or(
            eq(orders.id, order.id),
            eq(orders.parentId, order.id),
            order.ocoGroup ? eq(orders.ocoGroup, order.ocoGroup) : undefined,
          ),
        ),
      );
    const [fresh] = await this.db.select().from(orders).where(eq(orders.id, order.id));
    return toOrderDto(fresh ?? order);
  }

  /**
   * Moves a working order's limit or stop (dragging its line on the chart). Buys re-check
   * buying power at the new price. Trailing stops move by their trail, not here.
   */
  async amend(userId: string, orderId: string, input: AmendOrder): Promise<Order> {
    try {
      return await this.amendOrder(userId, orderId, input);
    } finally {
      this.ordersChanged();
    }
  }

  private async amendOrder(userId: string, orderId: string, input: AmendOrder): Promise<Order> {
    const parsed = amendOrderSchema.safeParse(input);
    if (!parsed.success) {
      throw new OrderRejectedError(parsed.error.issues[0]?.message ?? "Invalid change");
    }
    const account = await this.accountFor(userId);
    const now = this.clock();
    const updated = await this.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(paperAccounts)
        .where(eq(paperAccounts.id, account.id))
        .for("update");
      const [order] = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.accountId, account.id)))
        .for("update");
      if (!order || !locked) throw new NotFoundError("order not found");
      if (!LIVE.includes(order.status as (typeof LIVE)[number])) {
        throw new OrderRejectedError(`This order is already ${order.status}`);
      }
      const { limitPrice, stopPrice } = parsed.data;
      const hasLimit = order.type === "limit" || order.type === "stop_limit";
      const hasStop = order.type === "stop" || order.type === "stop_limit";
      if (limitPrice && !hasLimit) throw new OrderRejectedError("This order has no limit price");
      if (stopPrice && !hasStop) {
        throw new OrderRejectedError(
          order.type === "trailing_stop"
            ? "Trailing stops follow the price; change the trail instead"
            : "This order has no stop price",
        );
      }
      const limit = limitPrice ? D.dec(limitPrice) : optDec(order.limitPrice);
      const stop = stopPrice ? D.dec(stopPrice) : optDec(order.stopPrice);
      if (
        order.type === "stop_limit" &&
        order.side === "sell" &&
        limit &&
        stop &&
        D.cmp(limit, stop) > 0
      ) {
        throw new OrderRejectedError("A sell stop-limit's limit must be at or below its stop");
      }

      let reservedCash = order.reservedCash;
      if (order.side === "buy" && order.status === "open" && order.qty) {
        const qty = D.dec(order.qty);
        const basis = hasLimit && limit ? limit : D.mul(stop ?? D.ZERO, D.dec("1.02"));
        const reserve = amountFor(qty, basis);
        const available = D.sub(
          D.dec(locked.cash),
          await this.reservedCash(tx, account.id, order.id),
        );
        if (D.cmp(reserve, available) > 0) {
          throw new OrderRejectedError(
            `Not enough buying power: needs $${D.cash(reserve)}, you have $${D.cash(available)}`,
          );
        }
        reservedCash = D.cash(reserve);
      }
      const [row] = await tx
        .update(orders)
        .set({
          ...(limitPrice ? { limitPrice: D.price(D.dec(limitPrice)) } : {}),
          ...(stopPrice ? { stopPrice: D.price(D.dec(stopPrice)), triggeredAt: null } : {}),
          reservedCash,
          // Bars from before the change must not fill it at the new price.
          activatedAt: order.status === "open" ? now : order.activatedAt,
        })
        .where(eq(orders.id, order.id))
        .returning();
      if (!row) throw new NotFoundError("order not found");
      return row;
    });

    // Dragged to a price that's already reached: fill now if the market is open.
    if (updated.status === "open" && (await this.market.status()).session === "open") {
      const snap = (await this.market.snapshots([updated.symbol]))[updated.symbol];
      if (snap) await this.process(updated, snap, now);
    }
    const [fresh] = await this.db.select().from(orders).where(eq(orders.id, updated.id));
    return toOrderDto(fresh ?? updated);
  }

  // -------------------------------------------------------------------------------------------
  // Deciding fills
  // -------------------------------------------------------------------------------------------

  /** Decides what a live quote means for one working order. */
  private decideFromQuote(order: OrderRow, snap: Snapshot, now: Date): Decision {
    const last = snap.price > 0 ? D.round(D.dec(snap.price), D.PRICE_DP) : null;
    const limit = optDec(order.limitPrice);
    const stop = optDec(order.stopPrice);
    switch (order.type) {
      case "market":
        return { fill: marketFillPrice(order.side, snap) };
      case "limit":
        return { fill: limit ? limitFillFromQuote(order.side, limit, snap) : null };
      case "stop":
        return {
          fill:
            stop && last && stopTriggered(order.side, stop, last)
              ? marketFillPrice(order.side, snap)
              : null,
        };
      case "stop_limit": {
        if (!limit || !stop || !last) return {};
        if (!order.triggeredAt) {
          if (!stopTriggered(order.side, stop, last)) return {};
          return { patch: { triggeredAt: now }, fill: limitFillFromQuote(order.side, limit, snap) };
        }
        return { fill: limitFillFromQuote(order.side, limit, snap) };
      }
      case "trailing_stop": {
        if (!last) return {};
        const prev = optDec(order.watermark) ?? last;
        const mark = nextWatermark(order.side, prev, last);
        const trigger = trailingStopPrice(order.side, mark, trailOf(order));
        const patch =
          D.cmp(mark, prev) !== 0
            ? { watermark: D.price(mark), stopPrice: D.price(trigger) }
            : undefined;
        return {
          patch,
          fill: stopTriggered(order.side, trigger, last) ? marketFillPrice(order.side, snap) : null,
        };
      }
    }
  }

  /**
   * Walks 1-minute bars since the order became active, so moves between polls aren't missed.
   * Bars are visited in order; a trailing stop's mark only moves after a bar fails to trigger it.
   */
  private decideFromBars(order: OrderRow, bars: Bar[], now: Date): Decision {
    const from = (order.activatedAt ?? order.createdAt).getTime() / 1000;
    const limit = optDec(order.limitPrice);
    const stop = optDec(order.stopPrice);
    let mark = optDec(order.watermark);
    let triggered = Boolean(order.triggeredAt);
    const patch: Partial<NewOrder> = {};
    for (const bar of bars) {
      if (bar.t < from) continue;
      switch (order.type) {
        case "limit": {
          const fill = limit ? limitFillFromBar(order.side, limit, bar) : null;
          if (fill) return { fill };
          break;
        }
        case "stop": {
          const fill = stop ? stopFillFromBar(order.side, stop, bar) : null;
          if (fill) return { fill };
          break;
        }
        case "stop_limit": {
          if (!limit || !stop) break;
          if (!triggered && stopTouchedByBar(order.side, stop, bar)) {
            triggered = true;
            patch.triggeredAt = now;
          }
          const fill = triggered ? limitFillFromBar(order.side, limit, bar) : null;
          if (fill) return { fill, patch };
          break;
        }
        case "trailing_stop": {
          if (!mark) break;
          const trigger = trailingStopPrice(order.side, mark, trailOf(order));
          const fill = stopFillFromBar(order.side, trigger, bar);
          if (fill) return { fill };
          mark = nextWatermark(order.side, mark, D.dec(order.side === "sell" ? bar.h : bar.l));
          break;
        }
      }
    }
    if (
      order.type === "trailing_stop" &&
      mark &&
      order.watermark &&
      D.cmp(mark, D.dec(order.watermark)) !== 0
    ) {
      patch.watermark = D.price(mark);
      patch.stopPrice = D.price(trailingStopPrice(order.side, mark, trailOf(order)));
    }
    return Object.keys(patch).length ? { patch } : {};
  }

  /** Applies a decision: persists moved stops/triggers, then fills. True when it filled. */
  private async apply(order: OrderRow, d: Decision): Promise<boolean> {
    if (d.patch && Object.keys(d.patch).length) {
      await this.db
        .update(orders)
        .set(d.patch)
        .where(and(eq(orders.id, order.id), eq(orders.status, "open")));
    }
    if (!d.fill) return false;
    return (await this.fill(order.id, d.fill))?.status === "filled";
  }

  private process(order: OrderRow, snap: Snapshot, now: Date) {
    return this.apply(order, this.decideFromQuote(order, snap, now));
  }

  // -------------------------------------------------------------------------------------------
  // Filling
  // -------------------------------------------------------------------------------------------

  /**
   * Executes one order at `fp` in a single transaction: fill row, ledger entry, cash, position,
   * order status, and the knock-on effects (bracket exits start working, OCO siblings cancel).
   * Idempotent: an order that's no longer open is left alone.
   */
  async fill(orderId: string, fp: FillPrice): Promise<OrderRow | null> {
    const now = this.clock();
    return this.db.transaction(async (tx) => {
      const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
      if (order?.status !== "open") return null;
      const [account] = await tx
        .select()
        .from(paperAccounts)
        .where(eq(paperAccounts.id, order.accountId))
        .for("update");
      if (!account) return null;

      const reject = async (reason: string) => {
        const [r] = await tx
          .update(orders)
          .set({ status: "rejected", rejectReason: reason, closedAt: now, reservedCash: "0" })
          .where(eq(orders.id, order.id))
          .returning();
        // A bracket entry that never filled takes its waiting exits with it.
        await tx
          .update(orders)
          .set({ status: "canceled", closedAt: now })
          .where(and(eq(orders.parentId, order.id), eq(orders.status, "held")));
        await notify(tx, {
          userId: account.userId,
          kind: "order",
          title: `${order.side === "buy" ? "Buy" : "Sell"} order for ${order.symbol} rejected`,
          body: reason,
          link: `/stocks/${encodeURIComponent(order.symbol)}`,
          createdAt: now,
        });
        return r ?? null;
      };

      const asset = await this.market.asset(order.symbol);
      const notional = optDec(order.notional);
      const qty =
        optDec(order.qty) ??
        (notional ? qtyForNotional(notional, fp.price, asset?.fractionable ?? false) : D.ZERO);
      if (D.isZero(qty)) return reject("Amount too small to buy a share at the fill price");
      const amount = amountFor(qty, fp.price);
      const cash = D.dec(account.cash);

      const posRow = await this.position(tx, account.id, order.symbol);
      const pos = posRow
        ? {
            qty: D.dec(posRow.qty),
            avgCost: D.dec(posRow.avgCost),
            realizedPnl: D.dec(posRow.realizedPnl),
          }
        : EMPTY_POSITION;

      let next: typeof pos;
      let newCash: D.Dec;
      if (order.side === "buy") {
        const otherReserved = await this.reservedCash(tx, account.id, order.id);
        if (D.cmp(amount, D.sub(cash, otherReserved)) > 0) {
          return reject("Not enough buying power at the fill price");
        }
        next = applyBuy(pos, qty, fp.price);
        newCash = D.sub(cash, amount);
      } else {
        if (D.cmp(qty, pos.qty) > 0) return reject("Not enough shares to sell");
        next = applySell(pos, qty, fp.price);
        newCash = D.add(cash, amount);
      }

      await tx.insert(fills).values({
        orderId: order.id,
        accountId: account.id,
        symbol: order.symbol,
        side: order.side,
        qty: D.qty(qty),
        price: D.price(fp.price),
        amount: D.cash(amount),
        priceSource: fp.source,
        createdAt: now,
      });
      await tx.insert(ledgerEntries).values({
        accountId: account.id,
        kind: order.side,
        amount: D.cash(order.side === "buy" ? D.neg(amount) : amount),
        note: `${order.side === "buy" ? "Bought" : "Sold"} ${fmtQty(qty)} ${order.symbol} @ ${D.price(fp.price)}`,
        createdAt: now,
      });
      await tx
        .update(paperAccounts)
        .set({ cash: D.cash(newCash) })
        .where(eq(paperAccounts.id, account.id));
      const posValues = {
        qty: D.qty(next.qty),
        avgCost: D.toFixed(next.avgCost, 6),
        realizedPnl: D.cash(next.realizedPnl),
      };
      await tx
        .insert(positions)
        .values({ accountId: account.id, symbol: order.symbol, ...posValues })
        .onConflictDoUpdate({ target: [positions.accountId, positions.symbol], set: posValues });
      const [filled] = await tx
        .update(orders)
        .set({
          status: "filled",
          qty: D.qty(qty),
          filledQty: D.qty(qty),
          avgFillPrice: D.price(fp.price),
          reservedCash: "0",
          filledAt: now,
          closedAt: now,
        })
        .where(eq(orders.id, order.id))
        .returning();

      // One exit filled: the other side of the pair is no longer needed.
      if (order.ocoGroup) {
        await tx
          .update(orders)
          .set({ status: "canceled", closedAt: now, reservedCash: "0" })
          .where(
            and(
              eq(orders.ocoGroup, order.ocoGroup),
              ne(orders.id, order.id),
              inArray(orders.status, [...LIVE]),
            ),
          );
      }
      // Entry filled: its exits start working, sized to what was actually bought.
      await tx
        .update(orders)
        .set({ status: "open", qty: D.qty(qty), activatedAt: now })
        .where(and(eq(orders.parentId, order.id), eq(orders.status, "held")));

      const kind = {
        market: "",
        limit: " (limit)",
        stop: " (stop)",
        stop_limit: " (stop limit)",
        trailing_stop: " (trailing stop)",
      }[order.type];
      await notify(tx, {
        userId: account.userId,
        kind: "fill",
        title: `${order.side === "buy" ? "Bought" : "Sold"} ${fmtQty(qty)} ${order.symbol} at $${D.toFixed(fp.price, 2)}`,
        body:
          `${order.side === "buy" ? "Cost" : "Proceeds"} $${D.cash(amount)}${kind}.` +
          (order.side === "sell" && !D.isZero(D.sub(next.realizedPnl, pos.realizedPnl))
            ? ` Realised P&L $${D.cash(D.sub(next.realizedPnl, pos.realizedPnl))}.`
            : ""),
        link: `/stocks/${encodeURIComponent(order.symbol)}`,
        createdAt: now,
      });
      return filled ?? null;
    });
  }

  // -------------------------------------------------------------------------------------------
  // Background processing
  // -------------------------------------------------------------------------------------------

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Makes the next tick re-read the orders table. */
  private ordersChanged() {
    this.ordersVersion++;
    this.openOrders = null;
  }

  private async loadOpenOrders() {
    const version = this.ordersVersion;
    const rows = await this.db
      .select({ expiresAt: orders.expiresAt })
      .from(orders)
      .where(eq(orders.status, "open"));
    const expiries = rows.flatMap((r) => (r.expiresAt ? [r.expiresAt.getTime()] : []));
    const found = {
      any: rows.length > 0,
      nextExpiry: expiries.length ? Math.min(...expiries) : null,
    };
    // An order placed while we were reading may be missing from `rows`: look again next tick.
    if (version === this.ordersVersion) this.openOrders = found;
    return found;
  }

  /**
   * One pass: expire, fill what's fillable, record equity, apply corporate actions. Only queries
   * the database when one of those is due.
   */
  async tick(): Promise<{ filled: number; expired: number }> {
    if (this.ticking) return { filled: 0, expired: 0 };
    this.ticking = true;
    try {
      const now = this.clock();
      let open = this.openOrders ?? (await this.loadOpenOrders());
      const expiryDue = open.nextExpiry !== null && open.nextExpiry <= now.getTime();
      const expired = expiryDue
        ? await this.db
            .update(orders)
            .set({ status: "expired", closedAt: now, reservedCash: "0" })
            .where(and(eq(orders.status, "open"), lte(orders.expiresAt, now)))
            .returning({
              id: orders.id,
              accountId: orders.accountId,
              symbol: orders.symbol,
              side: orders.side,
            })
        : [];
      if (expired.length) {
        const owners = await this.db
          .select({ id: paperAccounts.id, userId: paperAccounts.userId })
          .from(paperAccounts)
          .where(inArray(paperAccounts.id, [...new Set(expired.map((e) => e.accountId))]));
        const userOf = new Map(owners.map((o) => [o.id, o.userId]));
        await notify(
          this.db,
          expired.flatMap((e) => {
            const userId = userOf.get(e.accountId);
            return userId
              ? [
                  {
                    userId,
                    kind: "order" as const,
                    title: `${e.side === "buy" ? "Buy" : "Sell"} order for ${e.symbol} expired`,
                    body: "Day orders that haven't filled by 4pm ET expire.",
                    link: `/stocks/${encodeURIComponent(e.symbol)}`,
                    createdAt: now,
                  },
                ]
              : [];
          }),
        );
        await this.db
          .update(orders)
          .set({ status: "canceled", closedAt: now })
          .where(
            and(
              inArray(
                orders.parentId,
                expired.map((e) => e.id),
              ),
              eq(orders.status, "held"),
            ),
          );
      }

      if (expiryDue) {
        this.ordersChanged();
        open = await this.loadOpenOrders();
      }

      const status = await this.market.status();
      // Once per New York date (ex-dates and payable dates are dates), then hourly in the session.
      const today = nyParts(now).date;
      if (
        this.lastCorporateActionsDate !== today ||
        (status.session === "open" &&
          now.getTime() - this.lastCorporateActions >= CORPORATE_ACTIONS_MS)
      ) {
        this.lastCorporateActionsDate = today;
        this.lastCorporateActions = now.getTime();
        await applyCorporateActions(this.db, this.market, now, this.log);
      }

      let filled = 0;
      if (status.session === "open" && open.any) {
        filled = await this.fillOpenOrders(now);
        // Fills close orders and can open bracket exits.
        if (filled) this.ordersChanged();
      }
      await this.recordEquityIfDue(now, status.session);
      return { filled, expired: expired.length };
    } catch (err) {
      this.log?.error({ err }, "trading engine tick failed");
      return { filled: 0, expired: 0 };
    } finally {
      this.ticking = false;
    }
  }

  private async fillOpenOrders(now: Date): Promise<number> {
    const open = await this.db
      .select()
      .from(orders)
      .where(eq(orders.status, "open"))
      .orderBy(asc(orders.createdAt));
    if (open.length === 0) {
      this.ordersChanged(); // cancelled since we last looked
      return 0;
    }
    let filled = 0;
    const symbols = [...new Set(open.map((o) => o.symbol))];
    const snaps: Record<string, Snapshot> = {};
    for (let i = 0; i < symbols.length; i += 50) {
      Object.assign(snaps, await this.market.snapshots(symbols.slice(i, i + 50)));
    }

    const done = new Set<string>();
    for (const order of open) {
      const snap = snaps[order.symbol];
      if (snap && (await this.process(order, snap, now))) {
        filled++;
        done.add(order.id);
      }
    }

    if (now.getTime() - this.lastBarCheck >= BAR_CHECK_MS) {
      this.lastBarCheck = now.getTime();
      filled += await this.reconcileWithBars(now, done);
    }
    return filled;
  }

  /** Re-reads still-open price-triggered orders and checks them against 1-minute bars. */
  private async reconcileWithBars(now: Date, skip: Set<string>): Promise<number> {
    const pending = (
      await this.db
        .select()
        .from(orders)
        .where(and(eq(orders.status, "open"), notInArray(orders.type, ["market"])))
    ).filter((o) => !skip.has(o.id));
    let filled = 0;
    const bySymbol = new Map<string, OrderRow[]>();
    for (const o of pending) bySymbol.set(o.symbol, [...(bySymbol.get(o.symbol) ?? []), o]);
    for (const [symbol, list] of bySymbol) {
      const earliest = Math.min(...list.map((o) => (o.activatedAt ?? o.createdAt).getTime()));
      const start = new Date(Math.max(earliest, now.getTime() - 24 * 3600_000));
      let bars: Bar[];
      try {
        bars = await this.market.provider.bars(symbol, "1Min", start, now);
      } catch (err) {
        this.log?.warn({ err, symbol }, "bar reconciliation failed");
        continue;
      }
      for (const order of list) {
        // A sibling may have filled (and cancelled this one) earlier in the loop.
        const [current] = await this.db.select().from(orders).where(eq(orders.id, order.id));
        if (current?.status !== "open") continue;
        if (await this.apply(current, this.decideFromBars(current, bars, now))) filled++;
      }
    }
    return filled;
  }

  async listOrders(
    userId: string,
    opts: { status?: "open" | "closed"; symbol?: string; limit?: number },
  ) {
    const account = await this.accountFor(userId);
    const rows = await this.db
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.accountId, account.id),
          opts.status === "open" ? inArray(orders.status, [...LIVE]) : undefined,
          opts.status === "closed" ? notInArray(orders.status, [...LIVE]) : undefined,
          opts.symbol ? eq(orders.symbol, normalizeSymbol(opts.symbol)) : undefined,
        ),
      )
      .orderBy(desc(orders.createdAt))
      .limit(Math.min(opts.limit ?? 100, 500));
    return rows.map((r) => toOrderDto(r));
  }

  // -------------------------------------------------------------------------------------------
  // Valuation
  // -------------------------------------------------------------------------------------------

  private async value(accountId: string, cash: D.Dec, snaps?: Record<string, Snapshot>) {
    const rows = await this.db
      .select()
      .from(positions)
      .where(and(eq(positions.accountId, accountId), sql`${positions.qty} > 0`));
    const prices = snaps ?? (await this.market.snapshots(rows.map((r) => r.symbol)));
    let positionsValue = 0;
    let dayChange = 0;
    const list: Position[] = rows.map((r) => {
      const qty = Number(r.qty);
      const avg = Number(r.avgCost);
      const snap = prices[r.symbol];
      const price = snap?.price ?? null;
      const marketValue = price != null ? qty * price : null;
      positionsValue += marketValue ?? qty * avg;
      const posDay = snap?.change != null ? qty * snap.change : null;
      dayChange += posDay ?? 0;
      const costBasis = qty * avg;
      const unrealized = marketValue != null ? marketValue - costBasis : null;
      return {
        symbol: r.symbol,
        qty: r.qty,
        avgCost: r.avgCost,
        costBasis: costBasis.toFixed(2),
        realizedPnl: r.realizedPnl,
        price,
        marketValue,
        unrealizedPnl: unrealized,
        unrealizedPct: unrealized != null && costBasis > 0 ? unrealized / costBasis : null,
        dayChange: posDay,
        dayChangePct: snap?.changePct ?? null,
      };
    });
    return { list, positionsValue, dayChange, equity: D.toNumber(cash) + positionsValue };
  }

  async portfolio(userId: string): Promise<Portfolio> {
    const account = await this.accountFor(userId);
    const cash = D.dec(account.cash);
    const reserved = await this.reservedCash(this.db, account.id);
    const v = await this.value(account.id, cash);
    const start = Number(account.startingBalance);
    const prevEquity = v.equity - v.dayChange;
    return {
      source: this.market.source,
      startingBalance: account.startingBalance,
      cash: account.cash,
      buyingPower: D.cash(D.max(D.ZERO, D.sub(cash, reserved))),
      positionsValue: v.positionsValue,
      equity: v.equity,
      dayChange: v.dayChange,
      dayChangePct: prevEquity > 0 ? v.dayChange / prevEquity : null,
      totalPnl: v.equity - start,
      totalPnlPct: start > 0 ? (v.equity - start) / start : 0,
      positions: v.list.sort((a, b) => (b.marketValue ?? 0) - (a.marketValue ?? 0)),
    };
  }

  async listFills(userId: string, opts: { symbol?: string; limit?: number }): Promise<Fill[]> {
    const account = await this.accountFor(userId);
    const rows = await this.db
      .select()
      .from(fills)
      .where(
        and(
          eq(fills.accountId, account.id),
          opts.symbol ? eq(fills.symbol, normalizeSymbol(opts.symbol)) : undefined,
        ),
      )
      .orderBy(desc(fills.createdAt))
      .limit(Math.min(opts.limit ?? 100, 500));
    return rows.map((f) => ({
      id: f.id,
      orderId: f.orderId,
      symbol: f.symbol,
      side: f.side,
      qty: f.qty,
      price: f.price,
      amount: f.amount,
      priceSource: f.priceSource,
      createdAt: f.createdAt.toISOString(),
    }));
  }

  async equity(userId: string, range: EquityRange) {
    const account = await this.accountFor(userId);
    const now = this.clock();
    const day = 86_400_000;
    const since: Record<EquityRange, Date> = {
      "1D": nyTime(nyParts(now).date),
      "1W": new Date(now.getTime() - 7 * day),
      "1M": new Date(now.getTime() - 31 * day),
      "3M": new Date(now.getTime() - 92 * day),
      "1Y": new Date(now.getTime() - 366 * day),
      ALL: new Date(0),
    };
    // Short ranges use 5-minute points; longer ones only the daily closes.
    const intraday = range === "1D" || range === "1W";
    const rows = await this.db
      .select({ at: equitySnapshots.at, equity: equitySnapshots.equity })
      .from(equitySnapshots)
      .where(
        and(
          eq(equitySnapshots.accountId, account.id),
          gte(equitySnapshots.at, since[range]),
          intraday ? undefined : eq(equitySnapshots.kind, "close"),
        ),
      )
      .orderBy(asc(equitySnapshots.at));
    const points = rows.map((r) => ({
      t: Math.floor(r.at.getTime() / 1000),
      equity: Number(r.equity),
    }));
    const live = await this.value(account.id, D.dec(account.cash));
    points.push({
      t: Math.floor(now.getTime() / 1000),
      equity: Math.round(live.equity * 100) / 100,
    });
    return { range, points };
  }

  /** Every 5 minutes while the market is open, plus one closing point per trading day. */
  private async recordEquityIfDue(now: Date, session: string) {
    const parts = nyParts(now);
    const close = isTradingDay(parts.date) ? sessionCloseAt(parts.date) : null;
    const afterClose = close !== null && now.getTime() >= close.getTime();
    if (session === "open" && now.getTime() - this.lastIntradaySnapshot >= INTRADAY_SNAPSHOT_MS) {
      this.lastIntradaySnapshot = now.getTime();
      await this.recordEquity(now, "intraday");
    } else if (session !== "open" && afterClose && this.lastCloseSnapshotDate !== parts.date) {
      this.lastCloseSnapshotDate = parts.date;
      const [existing] = await this.db
        .select({ id: equitySnapshots.id })
        .from(equitySnapshots)
        .where(and(eq(equitySnapshots.kind, "close"), gte(equitySnapshots.at, close ?? now)))
        .limit(1);
      if (!existing) await this.recordEquity(now, "close");
    }
  }

  async recordEquity(at: Date, kind: "intraday" | "close") {
    const accounts = await this.db
      .select()
      .from(paperAccounts)
      .where(eq(paperAccounts.status, "active"));
    if (accounts.length === 0) return;
    const held = await this.db
      .selectDistinct({ symbol: positions.symbol })
      .from(positions)
      .where(
        and(
          inArray(
            positions.accountId,
            accounts.map((a) => a.id),
          ),
          sql`${positions.qty} > 0`,
        ),
      );
    const snaps: Record<string, Snapshot> = {};
    const symbols = held.map((h) => h.symbol);
    for (let i = 0; i < symbols.length; i += 50) {
      Object.assign(snaps, await this.market.snapshots(symbols.slice(i, i + 50)));
    }
    const values = [];
    for (const a of accounts) {
      const v = await this.value(a.id, D.dec(a.cash), snaps);
      values.push({ accountId: a.id, at, kind, equity: v.equity.toFixed(2), cash: a.cash });
    }
    await this.db.insert(equitySnapshots).values(values);
  }
}
