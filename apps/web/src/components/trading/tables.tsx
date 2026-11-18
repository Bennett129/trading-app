"use client";

import { type Fill, formatUsd, type Order, type Position } from "@trading/shared";
import { Loader2, X } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/cn";
import { formatChange, formatPct, formatPrice, trendClass } from "@/lib/format";
import { useCancelOrder } from "@/lib/trading";

const trim = (s: string | null) =>
  s == null ? "—" : s.includes(".") ? s.replace(/\.?0+$/, "") : s;
// Exchange time, matching the charts.
const etFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const when = { format: (d: Date) => `${etFmt.format(d)} ET` };

const th = "px-3 py-2 text-left text-xs font-medium text-muted";
const td = "px-3 py-(--pad) whitespace-nowrap";

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="px-4 py-8 text-center text-sm text-muted">{children}</p>;
}

function SymbolLink({ symbol }: { symbol: string }) {
  return (
    <Link
      href={`/stocks/${encodeURIComponent(symbol)}`}
      className="font-mono font-semibold hover:text-accent"
    >
      {symbol}
    </Link>
  );
}

export function PositionsTable({ positions }: { positions: Position[] }) {
  if (positions.length === 0) {
    return <Empty>No positions yet. Search for a stock and place your first order.</Empty>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">Positions</caption>
        <thead className="border-b">
          <tr>
            <th className={th}>Symbol</th>
            <th className={cn(th, "text-right")}>Shares</th>
            <th className={cn(th, "text-right")}>Avg cost</th>
            <th className={cn(th, "text-right")}>Price</th>
            <th className={cn(th, "text-right")}>Market value</th>
            <th className={cn(th, "text-right")}>Today</th>
            <th className={cn(th, "text-right")}>Total return</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {positions.map((p) => (
            <tr key={p.symbol} className="hover:bg-surface-2/50">
              <td className={td}>
                <SymbolLink symbol={p.symbol} />
              </td>
              <td className={cn(td, "num text-right")}>{trim(p.qty)}</td>
              <td className={cn(td, "num text-right")}>{formatPrice(Number(p.avgCost))}</td>
              <td className={cn(td, "num text-right")}>{formatPrice(p.price)}</td>
              <td className={cn(td, "num text-right font-medium")}>
                {p.marketValue != null ? formatUsd(p.marketValue) : "—"}
              </td>
              <td className={cn(td, "num text-right", trendClass(p.dayChange))}>
                {formatChange(p.dayChange)}
                <span className="ml-1 text-xs">({formatPct(p.dayChangePct)})</span>
              </td>
              <td className={cn(td, "num text-right", trendClass(p.unrealizedPnl))}>
                {formatChange(p.unrealizedPnl)}
                <span className="ml-1 text-xs">({formatPct(p.unrealizedPct)})</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const usd = (v: string | null) => `$${formatPrice(Number(v))}`;

export function describeOrder(o: Order) {
  const amount = o.notional ? formatUsd(o.notional) : `${trim(o.qty)} sh`;
  const trail = o.trailPercent ? `${trim(o.trailPercent)}%` : usd(o.trailPrice);
  const how = {
    market: "market",
    limit: `limit ${usd(o.limitPrice)}`,
    stop: `stop ${usd(o.stopPrice)}`,
    stop_limit: `stop ${usd(o.stopPrice)} → limit ${usd(o.limitPrice)}${o.triggeredAt ? " (triggered)" : ""}`,
    trailing_stop: `trailing ${trail} · stop now ${usd(o.stopPrice)}`,
  }[o.type];
  let role: string | null = null;
  if (o.orderClass === "bracket") {
    role = !o.parentId ? "bracket entry" : o.type === "limit" ? "take-profit" : "stop-loss";
  } else if (o.orderClass === "oco") {
    role = o.type === "limit" ? "OCO take-profit" : "OCO stop-loss";
  }
  return { amount, how, role };
}

export function OpenOrdersTable({
  orders,
  showSymbol = true,
}: {
  orders: Order[];
  showSymbol?: boolean;
}) {
  const cancel = useCancelOrder();
  if (orders.length === 0) return <Empty>No open orders.</Empty>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">Open orders</caption>
        <thead className="border-b">
          <tr>
            {showSymbol && <th className={th}>Symbol</th>}
            <th className={th}>Order</th>
            <th className={th}>Placed</th>
            <th className={th}>Expires</th>
            <th className={th}>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {orders.map((o) => {
            const { amount, how, role } = describeOrder(o);
            const busy = cancel.isPending && cancel.variables === o.id;
            return (
              <tr key={o.id}>
                {showSymbol && (
                  <td className={td}>
                    <SymbolLink symbol={o.symbol} />
                  </td>
                )}
                <td className={td}>
                  <span
                    className={cn(
                      "font-medium capitalize",
                      o.side === "buy" ? "text-up" : "text-down",
                    )}
                  >
                    {o.side}
                  </span>{" "}
                  <span className="num">{amount}</span> <span className="text-muted">· {how}</span>
                  {role && (
                    <span className="ml-2 rounded bg-surface-2 px-1.5 py-0.5 text-[0.7rem] text-muted">
                      {role}
                    </span>
                  )}
                  {o.status === "held" && (
                    <span className="ml-2 rounded bg-accent/10 px-1.5 py-0.5 text-[0.7rem] text-accent">
                      waits for entry
                    </span>
                  )}
                </td>
                <td className={cn(td, "text-muted")}>{when.format(new Date(o.createdAt))}</td>
                <td className={cn(td, "text-muted")}>
                  {o.expiresAt ? when.format(new Date(o.expiresAt)) : "Until cancelled"}
                </td>
                <td className={cn(td, "text-right")}>
                  <button
                    type="button"
                    onClick={() => cancel.mutate(o.id)}
                    disabled={busy}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted hover:bg-surface-2 hover:text-down disabled:opacity-50"
                    aria-label={`Cancel ${o.side} order for ${o.symbol}`}
                  >
                    {busy ? (
                      <Loader2 className="size-3.5 animate-spin" aria-hidden />
                    ) : (
                      <X className="size-3.5" aria-hidden />
                    )}
                    Cancel
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {cancel.error && (
        <p role="alert" className="px-3 py-2 text-xs text-down">
          {cancel.error.message}
        </p>
      )}
    </div>
  );
}

export function FillsTable({ fills, showSymbol = true }: { fills: Fill[]; showSymbol?: boolean }) {
  if (fills.length === 0) return <Empty>No trades yet.</Empty>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">Trade history</caption>
        <thead className="border-b">
          <tr>
            <th className={th}>Time</th>
            {showSymbol && <th className={th}>Symbol</th>}
            <th className={th}>Side</th>
            <th className={cn(th, "text-right")}>Shares</th>
            <th className={cn(th, "text-right")}>Price</th>
            <th className={cn(th, "text-right")}>Amount</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {fills.map((f) => (
            <tr key={f.id}>
              <td className={cn(td, "text-muted")}>{when.format(new Date(f.createdAt))}</td>
              {showSymbol && (
                <td className={td}>
                  <SymbolLink symbol={f.symbol} />
                </td>
              )}
              <td className={cn(td, "capitalize", f.side === "buy" ? "text-up" : "text-down")}>
                {f.side}
              </td>
              <td className={cn(td, "num text-right")}>{trim(f.qty)}</td>
              <td className={cn(td, "num text-right")} title={`Price source: ${f.priceSource}`}>
                {formatPrice(Number(f.price))}
              </td>
              <td className={cn(td, "num text-right")}>
                {f.side === "buy" ? "−" : "+"}
                {formatUsd(f.amount)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
