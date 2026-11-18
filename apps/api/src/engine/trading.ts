import {
  type EquityRange,
  type Fill,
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
import { and, asc, desc, eq, gte, inArray, lte, ne, sql } from "drizzle-orm";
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
import { getActiveAccount } from "./accounts.js";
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
  qtyForNotional,
  reserveFor,
} from "./rules.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type OrderRow = typeof orders.$inferSelect;

/** A user-facing reason the order can't be placed (HTTP 422). */
export class OrderRejectedError extends Error {}
export class NotFoundError extends Error {}

const TICK_MS = 10_000;
const BAR_CHECK_MS = 60_000;
const INTRADAY_SNAPSHOT_MS = 5 * 60_000;

const toOrderDto = (o: OrderRow): Order => ({
  id: o.id,
  symbol: o.symbol,
  side: o.side,
  type: o.type,
  tif: o.tif,
  qty: o.qty,
  notional: o.notional,
  limitPrice: o.limitPrice,
  status: o.status,
  filledQty: o.filledQty,
  avgFillPrice: o.avgFillPrice,
  rejectReason: o.rejectReason,
  createdAt: o.createdAt.toISOString(),
  filledAt: o.filledAt?.toISOString() ?? null,
  closedAt: o.closedAt?.toISOString() ?? null,
  expiresAt: o.expiresAt?.toISOString() ?? null,
});

const optDec = (s: string | null | undefined) => (s == null ? null : D.dec(s));

export class TradingEngine {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private lastBarCheck = 0;
  private lastIntradaySnapshot = 0;
  private lastCloseSnapshotDate = "";

  constructor(
    private readonly db: Db,
    private readonly market: MarketService,
    private readonly clock: () => Date = () => new Date(),
    private readonly log?: FastifyBaseLogger,
  ) {}

  // -------------------------------------------------------------------------------------------
  // Placing orders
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

  /** Shares committed to open sell orders. */
  private async pendingSellQty(tx: Db | Tx, accountId: string, symbol: string) {
    const [row] = await tx
      .select({ total: sql<string>`coalesce(sum(${orders.qty}), 0)` })
      .from(orders)
      .where(
        and(
          eq(orders.accountId, accountId),
          eq(orders.symbol, symbol),
          eq(orders.side, "sell"),
          eq(orders.status, "open"),
        ),
      );
    return D.dec(row?.total ?? "0");
  }

  private async position(tx: Db | Tx, accountId: string, symbol: string) {
    const [row] = await tx
      .select()
      .from(positions)
      .where(and(eq(positions.accountId, accountId), eq(positions.symbol, symbol)));
    return row ?? null;
  }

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
    if (!parsed.success)
      throw new OrderRejectedError(parsed.error.issues[0]?.message ?? "invalid order");
    const o = parsed.data;
    const symbol = normalizeSymbol(o.symbol);
    const asset = SYMBOL_RE.test(symbol) ? await this.market.asset(symbol) : null;
    if (!asset) throw new OrderRejectedError(`Unknown symbol ${symbol}`);
    if (!asset.tradable) throw new OrderRejectedError(`${symbol} is not tradable`);

    const status = await this.market.status();
    const marketOpen = status.session === "open";
    const snap: Snapshot | undefined = (await this.market.snapshots([symbol]))[symbol];
    const est = snap ? marketFillPrice(o.side, snap) : null;
    const limit = optDec(o.limitPrice);
    if (!est && !limit) throw new OrderRejectedError(`No price available for ${symbol} right now`);
    // Estimated fill: market orders at the quote; limit orders at the limit (worst case).
    const estPrice = o.type === "limit" && limit ? limit : (est?.price ?? D.ZERO);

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

    const reserved = await this.reservedCash(tx, account.id);
    const buyingPower = D.sub(D.dec(account.cash), reserved);
    const pos = await this.position(tx, account.id, symbol);
    const sellable = D.max(
      D.ZERO,
      D.sub(optDec(pos?.qty) ?? D.ZERO, await this.pendingSellQty(tx, account.id, symbol)),
    );

    let reserve = D.ZERO;
    if (o.side === "buy") {
      reserve = reserveFor(o.type, qty, notional, limit, estPrice);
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
            : `You can sell at most ${D.qty(sellable).replace(/\.?0+$/, "")} shares`,
        );
      }
    }

    const warnings: string[] = [];
    if (!marketOpen) {
      warnings.push(
        o.type === "market"
          ? "The market is closed. This order will fill when it next opens, at the opening price."
          : "The market is closed. This order will work from the next open.",
      );
    }
    if (o.type === "limit" && est && limit) {
      const marketable =
        o.side === "buy" ? D.cmp(est.price, limit) <= 0 : D.cmp(est.price, limit) >= 0;
      if (marketable && marketOpen)
        warnings.push("The limit is already reached: this will fill now.");
    }
    if (o.type === "market" && notional && o.side === "buy") {
      warnings.push("Dollar orders buy as many shares as the amount covers at the fill price.");
    }

    return {
      input: o,
      symbol,
      asset,
      qty,
      notional: o.side === "buy" ? notional : null,
      limit,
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
    const account = await this.accountFor(userId);

    if (input.clientOrderId) {
      const [dupe] = await this.db
        .select()
        .from(orders)
        .where(
          and(eq(orders.accountId, account.id), eq(orders.clientOrderId, input.clientOrderId)),
        );
      if (dupe) return toOrderDto(dupe);
    }

    const now = this.clock();
    const { order, evaluation } = await this.db.transaction(async (tx) => {
      // Lock the account so two orders can't both spend the same buying power.
      const [locked] = await tx
        .select()
        .from(paperAccounts)
        .where(eq(paperAccounts.id, account.id))
        .for("update");
      if (locked?.status !== "active") throw new NotFoundError("no active paper account");
      const e = await this.evaluate(tx, locked, input);
      const [row] = await tx
        .insert(orders)
        .values({
          accountId: account.id,
          clientOrderId: e.input.clientOrderId ?? null,
          symbol: e.symbol,
          side: e.input.side,
          type: e.input.type,
          tif: e.input.tif,
          qty: e.qty ? D.qty(e.qty) : null,
          notional: e.notional ? D.cash(e.notional) : null,
          limitPrice: e.limit ? D.price(e.limit) : null,
          reservedCash: D.cash(e.reserve),
          expiresAt: e.input.tif === "day" ? dayOrderExpiry(now) : null,
          createdAt: now,
        })
        .returning();
      if (!row) throw new Error("order insert returned no row");
      return { order: row, evaluation: e };
    });

    // Marketable orders fill straight away while the market is open.
    if (evaluation.marketOpen) {
      const snap = (await this.market.snapshots([order.symbol]))[order.symbol];
      const price = snap ? this.fillPriceFromQuote(order, snap) : null;
      if (price) return toOrderDto((await this.fill(order.id, price)) ?? order);
    }
    return toOrderDto(order);
  }

  async cancel(userId: string, orderId: string): Promise<Order> {
    const account = await this.accountFor(userId);
    const [row] = await this.db
      .update(orders)
      .set({ status: "canceled", closedAt: this.clock(), reservedCash: "0" })
      .where(
        and(eq(orders.id, orderId), eq(orders.accountId, account.id), eq(orders.status, "open")),
      )
      .returning();
    if (row) return toOrderDto(row);
    const [existing] = await this.db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.accountId, account.id)));
    if (!existing) throw new NotFoundError("order not found");
    throw new OrderRejectedError(`This order is already ${existing.status}`);
  }

  // -------------------------------------------------------------------------------------------
  // Filling
  // -------------------------------------------------------------------------------------------

  private fillPriceFromQuote(order: OrderRow, snap: Snapshot): FillPrice | null {
    if (order.type === "market") return marketFillPrice(order.side, snap);
    const limit = optDec(order.limitPrice);
    return limit ? limitFillFromQuote(order.side, limit, snap) : null;
  }

  /**
   * Executes one order at `fp` in a single transaction: fill row, ledger entry, cash, position
   * and order status. Idempotent: an order that's no longer open is left alone.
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
        note: `${order.side === "buy" ? "Bought" : "Sold"} ${D.qty(qty).replace(/\.?0+$/, "")} ${order.symbol} @ ${D.price(fp.price)}`,
        createdAt: now,
      });
      await tx
        .update(paperAccounts)
        .set({ cash: D.cash(newCash) })
        .where(eq(paperAccounts.id, account.id));
      await tx
        .insert(positions)
        .values({
          accountId: account.id,
          symbol: order.symbol,
          qty: D.qty(next.qty),
          avgCost: D.toFixed(next.avgCost, 6),
          realizedPnl: D.cash(next.realizedPnl),
        })
        .onConflictDoUpdate({
          target: [positions.accountId, positions.symbol],
          set: {
            qty: D.qty(next.qty),
            avgCost: D.toFixed(next.avgCost, 6),
            realizedPnl: D.cash(next.realizedPnl),
          },
        });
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

  /** One pass: expire, fill what's fillable, record equity. Safe to call concurrently. */
  async tick(): Promise<{ filled: number; expired: number }> {
    if (this.ticking) return { filled: 0, expired: 0 };
    this.ticking = true;
    try {
      const now = this.clock();
      const expired = await this.db
        .update(orders)
        .set({ status: "expired", closedAt: now, reservedCash: "0" })
        .where(and(eq(orders.status, "open"), lte(orders.expiresAt, now)))
        .returning({ id: orders.id });

      const status = await this.market.status();
      let filled = 0;
      if (status.session === "open") filled = await this.fillOpenOrders(now);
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
    if (open.length === 0) return 0;
    let filled = 0;
    const symbols = [...new Set(open.map((o) => o.symbol))];
    const snaps: Record<string, Snapshot> = {};
    for (let i = 0; i < symbols.length; i += 50) {
      Object.assign(snaps, await this.market.snapshots(symbols.slice(i, i + 50)));
    }

    const stillOpen: OrderRow[] = [];
    for (const order of open) {
      const snap = snaps[order.symbol];
      const fp = snap ? this.fillPriceFromQuote(order, snap) : null;
      if (fp && (await this.fill(order.id, fp))?.status === "filled") filled++;
      else stillOpen.push(order);
    }

    // Reconcile limit orders against 1-minute bars, so crossings between polls still fill.
    if (now.getTime() - this.lastBarCheck >= BAR_CHECK_MS) {
      this.lastBarCheck = now.getTime();
      filled += await this.fillFromBars(
        stillOpen.filter((o) => o.type === "limit"),
        now,
      );
    }
    return filled;
  }

  private async fillFromBars(limitOrders: OrderRow[], now: Date): Promise<number> {
    let filled = 0;
    const bySymbol = new Map<string, OrderRow[]>();
    for (const o of limitOrders) bySymbol.set(o.symbol, [...(bySymbol.get(o.symbol) ?? []), o]);
    for (const [symbol, list] of bySymbol) {
      const earliest = Math.min(...list.map((o) => o.createdAt.getTime()));
      const start = new Date(Math.max(earliest, now.getTime() - 24 * 3600_000));
      let bars: Awaited<ReturnType<MarketService["provider"]["bars"]>>;
      try {
        bars = await this.market.provider.bars(symbol, "1Min", start, now);
      } catch (err) {
        this.log?.warn({ err, symbol }, "bar reconciliation failed");
        continue;
      }
      for (const order of list) {
        const limit = optDec(order.limitPrice);
        if (!limit) continue;
        // Only bars that start after the order existed can fill it.
        const placed = order.createdAt.getTime() / 1000;
        for (const bar of bars) {
          if (bar.t < placed) continue;
          const fp = limitFillFromBar(order.side, limit, bar);
          if (fp) {
            if ((await this.fill(order.id, fp))?.status === "filled") filled++;
            break;
          }
        }
      }
    }
    return filled;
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
          opts.status === "open" ? eq(orders.status, "open") : undefined,
          opts.status === "closed" ? ne(orders.status, "open") : undefined,
          opts.symbol ? eq(orders.symbol, normalizeSymbol(opts.symbol)) : undefined,
        ),
      )
      .orderBy(desc(orders.createdAt))
      .limit(Math.min(opts.limit ?? 100, 500));
    return rows.map(toOrderDto);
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
    const afterClose = parts.hour >= 16 && parts.weekday >= 1 && parts.weekday <= 5;
    if (session === "open" && now.getTime() - this.lastIntradaySnapshot >= INTRADAY_SNAPSHOT_MS) {
      this.lastIntradaySnapshot = now.getTime();
      await this.recordEquity(now, "intraday");
    } else if (session !== "open" && afterClose && this.lastCloseSnapshotDate !== parts.date) {
      this.lastCloseSnapshotDate = parts.date;
      const [existing] = await this.db
        .select({ id: equitySnapshots.id })
        .from(equitySnapshots)
        .where(
          and(eq(equitySnapshots.kind, "close"), gte(equitySnapshots.at, nyTime(parts.date, 16))),
        )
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
