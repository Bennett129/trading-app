/**
 * Splits and cash dividends for paper accounts. Runs from the engine tick (hourly).
 *
 * Eligibility uses the shares held at the ex-date open: today's position minus whatever was
 * bought or sold since then. Each action is recorded per account in the same transaction that
 * applies it, so re-running the job never applies anything twice.
 */
import { addDays, nyParts, nyTime } from "@trading/shared";
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db/client.js";
import {
  corporateActionApplications,
  fills,
  ledgerEntries,
  orders,
  paperAccounts,
  positions,
} from "../db/schema.js";
import type { CorporateAction } from "../market/provider.js";
import type { MarketService } from "../market/service.js";
import { notify } from "../notify/notifications.js";
import * as D from "./decimal.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** How far back to look for ex-dates (dividends can be payable weeks after the ex-date). */
const LOOKBACK_DAYS = 90;

const fmt = (n: number) => String(Number(n.toFixed(6)));

export async function applyCorporateActions(
  db: Db,
  market: MarketService,
  now: Date,
  log?: FastifyBaseLogger,
): Promise<number> {
  const today = nyParts(now).date;
  const accounts = await db.select().from(paperAccounts).where(eq(paperAccounts.status, "active"));
  if (accounts.length === 0) return 0;
  const held = await db
    .select({ accountId: positions.accountId, symbol: positions.symbol })
    .from(positions)
    .where(
      inArray(
        positions.accountId,
        accounts.map((a) => a.id),
      ),
    );
  const symbols = [...new Set(held.map((h) => h.symbol))];
  if (symbols.length === 0) return 0;

  let actions: CorporateAction[];
  try {
    actions = await market.provider.corporateActions(
      symbols,
      addDays(today, -LOOKBACK_DAYS),
      today,
    );
  } catch (err) {
    log?.warn({ err }, "could not load corporate actions");
    return 0;
  }
  actions.sort((a, b) => a.exDate.localeCompare(b.exDate));

  let applied = 0;
  for (const action of actions) {
    const due = action.kind === "split" ? action.exDate : action.payableDate;
    if (due > today) continue;
    const exOpen = nyTime(action.exDate, 9, 30);
    for (const account of accounts) {
      if (account.createdAt >= exOpen) continue;
      if (!held.some((h) => h.accountId === account.id && h.symbol === action.symbol)) continue;
      try {
        const done = await db.transaction((tx) => applyOne(tx, account.id, action, exOpen, now));
        if (done) applied++;
      } catch (err) {
        log?.error({ err, action, accountId: account.id }, "applying corporate action failed");
      }
    }
  }
  return applied;
}

async function applyOne(
  tx: Tx,
  accountId: string,
  action: CorporateAction,
  exOpen: Date,
  now: Date,
): Promise<boolean> {
  // Claim the action first: if it was already applied, nothing else runs.
  const [claimed] = await tx
    .insert(corporateActionApplications)
    .values({ accountId, actionId: action.id, kind: action.kind, symbol: action.symbol })
    .onConflictDoNothing()
    .returning();
  if (!claimed) return false;

  const [account] = await tx
    .select()
    .from(paperAccounts)
    .where(eq(paperAccounts.id, accountId))
    .for("update");
  const [pos] = await tx
    .select()
    .from(positions)
    .where(and(eq(positions.accountId, accountId), eq(positions.symbol, action.symbol)));
  if (!account || !pos) return false;

  const [since] = await tx
    .select({
      net: sql<string>`coalesce(sum(case when ${fills.side} = 'buy' then ${fills.qty} else -${fills.qty} end), 0)`,
    })
    .from(fills)
    .where(
      and(
        eq(fills.accountId, accountId),
        eq(fills.symbol, action.symbol),
        gte(fills.createdAt, exOpen),
      ),
    );
  const qtyNow = D.dec(pos.qty);
  const netSince = D.dec(since?.net ?? "0");
  const heldAtEx = D.sub(qtyNow, netSince);
  if (D.cmp(heldAtEx, D.ZERO) <= 0) {
    await tx
      .update(corporateActionApplications)
      .set({ detail: "not held on the ex-date" })
      .where(
        and(
          eq(corporateActionApplications.accountId, accountId),
          eq(corporateActionApplications.actionId, action.id),
        ),
      );
    return false;
  }

  if (action.kind === "dividend") {
    const amount = D.round(D.mul(heldAtEx, D.dec(action.rate)), D.CASH_DP);
    const note = `Dividend ${action.symbol}: ${D.qty(heldAtEx).replace(/\.?0+$/, "")} sh × $${fmt(action.rate)}`;
    if (D.cmp(amount, D.ZERO) > 0) {
      await tx.insert(ledgerEntries).values({
        accountId,
        kind: "dividend",
        amount: D.cash(amount),
        note,
        createdAt: now,
      });
      await tx
        .update(paperAccounts)
        .set({ cash: D.cash(D.add(D.dec(account.cash), amount)) })
        .where(eq(paperAccounts.id, accountId));
    }
    await tx
      .update(corporateActionApplications)
      .set({ detail: `${note} = $${D.cash(amount)}` })
      .where(
        and(
          eq(corporateActionApplications.accountId, accountId),
          eq(corporateActionApplications.actionId, action.id),
        ),
      );
    await notify(tx, {
      userId: account.userId,
      kind: "account",
      title: `Dividend from ${action.symbol}: $${D.cash(amount)}`,
      body: `${note}. Added to your cash.`,
      link: `/stocks/${encodeURIComponent(action.symbol)}`,
      createdAt: now,
    });
    return true;
  }

  // Split: shares held at the ex-date multiply; total cost is unchanged, so avg cost divides.
  const ratio = D.div(D.dec(action.newRate), D.dec(action.oldRate));
  const newQty = D.round(D.add(D.mul(heldAtEx, ratio), netSince), D.QTY_DP);
  const totalCost = D.mul(qtyNow, D.dec(pos.avgCost));
  const newAvg = D.isZero(newQty) ? D.ZERO : D.div(totalCost, newQty);
  await tx
    .update(positions)
    .set({ qty: D.qty(newQty), avgCost: D.toFixed(newAvg, 6) })
    .where(and(eq(positions.accountId, accountId), eq(positions.symbol, action.symbol)));

  // Orders placed before the split are restated in post-split shares and prices.
  const live = await tx
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.accountId, accountId),
        eq(orders.symbol, action.symbol),
        inArray(orders.status, ["open", "held"]),
        lt(orders.createdAt, exOpen),
      ),
    );
  const scale = (v: string | null, f: (x: D.Dec) => D.Dec, dp: number) =>
    v == null ? null : D.toFixed(f(D.dec(v)), dp);
  for (const o of live) {
    await tx
      .update(orders)
      .set({
        qty: scale(o.qty, (q) => D.mul(q, ratio), D.QTY_DP),
        limitPrice: scale(o.limitPrice, (p) => D.div(p, ratio), D.PRICE_DP),
        stopPrice: scale(o.stopPrice, (p) => D.div(p, ratio), D.PRICE_DP),
        trailPrice: scale(o.trailPrice, (p) => D.div(p, ratio), D.PRICE_DP),
        watermark: scale(o.watermark, (p) => D.div(p, ratio), D.PRICE_DP),
      })
      .where(eq(orders.id, o.id));
  }

  const label = `${fmt(action.newRate)}-for-${fmt(action.oldRate)} split`;
  const note = `${action.symbol} ${label}: ${D.qty(qtyNow).replace(/\.?0+$/, "")} → ${D.qty(newQty).replace(/\.?0+$/, "")} shares`;
  await tx
    .insert(ledgerEntries)
    .values({ accountId, kind: "split_adjust", amount: "0", note, createdAt: now });
  await tx
    .update(corporateActionApplications)
    .set({ detail: `${note}; ${live.length} open order(s) adjusted` })
    .where(
      and(
        eq(corporateActionApplications.accountId, accountId),
        eq(corporateActionApplications.actionId, action.id),
      ),
    );
  await notify(tx, {
    userId: account.userId,
    kind: "account",
    title: `${action.symbol} ${label}`,
    body: `${note}.${live.length ? ` ${live.length} open order(s) were adjusted to match.` : ""}`,
    link: `/stocks/${encodeURIComponent(action.symbol)}`,
    createdAt: now,
  });
  return true;
}
