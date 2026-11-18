"use client";

import { EQUITY_RANGES, type EquityRange, formatUsd } from "@trading/shared";
import { useId, useState } from "react";
import { EquityChart } from "@/components/chart/equity-chart";
import { FillsTable, OpenOrdersTable, PositionsTable } from "@/components/trading/tables";
import { cn } from "@/lib/cn";
import { formatPct, formatSignedUsd, trendClass } from "@/lib/format";
import { useEquity, useFills, useOrders, usePortfolio } from "@/lib/trading";

function Card({
  label,
  value,
  sub,
  subClass,
}: {
  label: string;
  value: string;
  sub?: string;
  subClass?: string;
}) {
  return (
    <div className="rounded-xl border bg-surface p-(--pad)">
      <p className="text-xs text-muted">{label}</p>
      <p className="num mt-1 text-xl font-semibold tracking-tight">{value}</p>
      {sub && <p className={cn("num mt-0.5 text-xs", subClass ?? "text-muted")}>{sub}</p>}
    </div>
  );
}

function Panel({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="rounded-xl border bg-surface">
      <h2 id={id} className="flex items-center gap-2 border-b px-4 py-3 text-sm font-semibold">
        {title}
        {count != null && count > 0 && (
          <span className="rounded-full bg-surface-2 px-2 text-xs font-medium text-muted">
            {count}
          </span>
        )}
      </h2>
      {children}
    </section>
  );
}

export function PortfolioView() {
  const [range, setRange] = useState<EquityRange>("1M");
  const portfolio = usePortfolio();
  const equity = useEquity(range);
  const open = useOrders("open");
  const fills = useFills();
  const name = useId();
  const p = portfolio.data;

  return (
    <div className="space-y-4">
      {portfolio.isError && (
        <p role="alert" className="rounded-lg border border-down/40 bg-down/10 p-3 text-sm">
          Couldn't load your portfolio. Retrying…
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card
          label="Account value"
          value={p ? formatUsd(p.equity) : "…"}
          sub={
            p ? `${formatSignedUsd(p.dayChange)} (${formatPct(p.dayChangePct)}) today` : undefined
          }
          subClass={p ? trendClass(p.dayChange) : undefined}
        />
        <Card
          label="Total return"
          value={p ? formatSignedUsd(p.totalPnl) : "…"}
          sub={
            p
              ? `${formatPct(p.totalPnlPct)} since start (${formatUsd(p.startingBalance, { maximumFractionDigits: 0 })})`
              : undefined
          }
          subClass={p ? trendClass(p.totalPnl) : undefined}
        />
        <Card
          label="Cash"
          value={p ? formatUsd(p.cash) : "…"}
          sub={p ? `${formatUsd(p.positionsValue)} invested` : undefined}
        />
        <Card
          label="Buying power"
          value={p ? formatUsd(p.buyingPower) : "…"}
          sub={p && p.buyingPower !== p.cash ? "Cash minus open buy orders" : undefined}
        />
      </div>

      <section aria-label="Account value chart" className="rounded-xl border bg-surface">
        <div className="flex items-center border-b px-3 py-2">
          <fieldset className="flex">
            <legend className="sr-only">Chart range</legend>
            {EQUITY_RANGES.map((r) => (
              <label key={r} className="cursor-pointer">
                <input
                  type="radio"
                  name={name}
                  className="peer sr-only"
                  checked={range === r}
                  onChange={() => setRange(r)}
                />
                <span
                  className={cn(
                    "block rounded-md px-2.5 py-1 text-xs font-semibold",
                    "peer-focus-visible:outline-2 peer-focus-visible:outline-accent",
                    range === r ? "bg-accent/12 text-accent" : "text-muted hover:text-text",
                  )}
                >
                  {r === "ALL" ? "All" : r}
                </span>
              </label>
            ))}
          </fieldset>
        </div>
        <div className="relative h-64">
          {equity.data && equity.data.points.length > 1 ? (
            <EquityChart
              points={equity.data.points}
              intraday={range === "1D" || range === "1W"}
              className="h-full w-full"
            />
          ) : (
            <p className="absolute inset-0 grid place-items-center px-6 text-center text-sm text-muted">
              {equity.isLoading
                ? "Loading…"
                : "Your account value is recorded every 5 minutes while the market is open and at each close. The chart fills in as you trade."}
            </p>
          )}
        </div>
      </section>

      <Panel title="Positions" count={p?.positions.length}>
        {p ? (
          <PositionsTable positions={p.positions} />
        ) : (
          <p className="p-4 text-sm text-muted">Loading…</p>
        )}
      </Panel>
      <Panel title="Open orders" count={open.data?.length}>
        <OpenOrdersTable orders={open.data ?? []} />
      </Panel>
      <Panel title="Trade history">
        <FillsTable fills={fills.data ?? []} />
      </Panel>
      {p?.source === "sample" && (
        <p className="text-xs text-muted">
          Valued with sample prices: Alpaca keys aren't working yet.
        </p>
      )}
    </div>
  );
}
