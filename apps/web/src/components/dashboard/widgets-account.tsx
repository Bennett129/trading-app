"use client";

import {
  type ChartEventKind,
  EQUITY_RANGES,
  type EquityRange,
  type FeedEvent,
  formatUsd,
  lineValueAt,
} from "@trading/shared";
import Link from "next/link";
import { useMemo } from "react";
import { EquityChart } from "@/components/chart/equity-chart";
import { OpenOrdersTable, PositionsTable } from "@/components/trading/tables";
import { useAlerts } from "@/lib/alerts";
import { cn } from "@/lib/cn";
import { useEventsFeed, useSnapshots } from "@/lib/dashboard";
import { formatPct, formatPrice, formatSignedUsd, trendClass } from "@/lib/format";
import { useEquity, useOrders, usePortfolio } from "@/lib/trading";
import { SymbolLink, WidgetMessage } from "./bits";

// --- Portfolio performance -----------------------------------------------------------------

export function PerformanceWidget({
  settings,
  onSettings,
}: {
  settings: { range: EquityRange };
  onSettings: (s: { range: EquityRange }) => void;
}) {
  const portfolio = usePortfolio();
  const equity = useEquity(settings.range);
  const p = portfolio.data;
  const points = equity.data?.points ?? [];
  const first = points[0]?.equity;
  const last = points.at(-1)?.equity;
  const change = first != null && last != null ? last - first : null;
  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-end justify-between gap-2 px-3 pt-2">
        <div>
          <p className="num text-xl font-semibold">{p ? formatUsd(p.equity) : "…"}</p>
          <p className={cn("num text-xs", trendClass(change))}>
            {change != null && first
              ? `${formatSignedUsd(change)} (${formatPct(change / first)})`
              : "—"}
          </p>
        </div>
        <fieldset className="flex">
          <legend className="sr-only">Range</legend>
          {EQUITY_RANGES.map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={settings.range === r}
              onClick={() => onSettings({ range: r })}
              className={cn(
                "rounded px-1.5 py-0.5 text-[0.7rem] font-semibold",
                settings.range === r ? "bg-accent/12 text-accent" : "text-muted hover:text-text",
              )}
            >
              {r}
            </button>
          ))}
        </fieldset>
      </div>
      <div className="min-h-0 flex-1">
        {points.length > 1 ? (
          <EquityChart
            points={points}
            intraday={settings.range === "1D" || settings.range === "1W"}
            className="h-full"
          />
        ) : (
          <WidgetMessage loading={equity.isPending}>
            {equity.isPending ? "Loading…" : "Not enough history yet."}
          </WidgetMessage>
        )}
      </div>
    </div>
  );
}

// --- Positions & orders --------------------------------------------------------------------

export function PositionsWidget({
  settings,
  onSettings,
}: {
  settings: { tab: "positions" | "orders" };
  onSettings: (s: { tab: "positions" | "orders" }) => void;
}) {
  const portfolio = usePortfolio();
  const orders = useOrders("open");
  const tabs = [
    { id: "positions" as const, label: `Positions (${portfolio.data?.positions.length ?? 0})` },
    { id: "orders" as const, label: `Open orders (${orders.data?.length ?? 0})` },
  ];
  return (
    <div className="flex h-full flex-col">
      <div
        role="tablist"
        aria-label="Positions and orders"
        className="flex gap-1 border-b px-2 py-1.5"
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={settings.tab === t.id}
            onClick={() => onSettings({ tab: t.id })}
            className={cn(
              "rounded-md px-2 py-0.5 text-xs font-medium",
              settings.tab === t.id ? "bg-accent/12 text-accent" : "text-muted hover:text-text",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {settings.tab === "positions" ? (
          <PositionsTable positions={portfolio.data?.positions ?? []} />
        ) : (
          <OpenOrdersTable orders={orders.data ?? []} />
        )}
      </div>
    </div>
  );
}

// --- Active alerts -------------------------------------------------------------------------

export function AlertsWidget() {
  const alerts = useAlerts();
  const active = (alerts.data ?? []).filter((a) => a.status === "active");
  const symbols = useMemo(() => [...new Set(active.map((a) => a.symbol))], [active]);
  const snaps = useSnapshots(symbols);
  const nowSec = Math.floor(Date.now() / 1000);
  const rows = active
    .map((a) => {
      const price = snaps.data?.[a.symbol]?.price ?? null;
      const level = lineValueAt(a, nowSec);
      const distance = price != null && level != null ? level / price - 1 : null;
      return { a, price, level, distance };
    })
    .sort((x, y) => Math.abs(x.distance ?? 9) - Math.abs(y.distance ?? 9));

  if (alerts.isPending) return <WidgetMessage loading>Loading…</WidgetMessage>;
  if (rows.length === 0) {
    return (
      <WidgetMessage>
        No active alerts. Use the bell tool on a{" "}
        <Link href="/stocks/AAPL" className="text-accent hover:underline">
          stock chart
        </Link>
        .
      </WidgetMessage>
    );
  }
  return (
    <ul className="h-full divide-y overflow-y-auto">
      {rows.map(({ a, level, distance }) => (
        <li key={a.id} className="flex items-center gap-2 px-3 py-1.5 text-sm">
          <SymbolLink symbol={a.symbol} className="w-14 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-xs text-muted">
            {a.kind === "trendline" ? "Trendline" : "Price"} {a.direction}{" "}
            <span className="num text-text">${formatPrice(level)}</span>
          </span>
          <span className="num text-xs" title="How far the price has to move to reach the alert">
            {distance == null ? "—" : formatPct(distance, 1)}
          </span>
          <span aria-hidden className="h-1.5 w-12 overflow-hidden rounded-full bg-surface-2">
            <span
              className="block h-full bg-accent"
              style={{
                width: `${distance == null ? 0 : Math.max(4, 100 - Math.min(100, Math.abs(distance) * 1000))}%`,
              }}
            />
          </span>
        </li>
      ))}
    </ul>
  );
}

// --- Events and insider/analyst feed -------------------------------------------------------

const KIND: Record<ChartEventKind, { label: string; cls: string }> = {
  earnings: { label: "Earnings", cls: "bg-accent/12 text-accent" },
  dividend: { label: "Dividend", cls: "bg-surface-2 text-muted" },
  split: { label: "Split", cls: "bg-surface-2 text-muted" },
  analyst_up: { label: "Upgrade", cls: "bg-up/12 text-up" },
  analyst_down: { label: "Downgrade", cls: "bg-down/12 text-down" },
  analyst_other: { label: "Analyst", cls: "bg-surface-2 text-muted" },
  insider_buy: { label: "Insider buy", cls: "bg-up/12 text-up" },
  insider_sell: { label: "Insider sell", cls: "bg-down/12 text-down" },
};

const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const fmtDay = (d: string) => day.format(new Date(`${d}T00:00:00Z`));

function FeedList({ events }: { events: FeedEvent[] }) {
  return (
    <ul className="h-full divide-y overflow-y-auto">
      {events.map((e, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: events have no id
        <li key={i} className="flex gap-2 px-3 py-1.5 text-sm">
          <span className="num w-12 shrink-0 text-xs leading-5 text-muted">{fmtDay(e.date)}</span>
          <SymbolLink symbol={e.symbol} className="w-12 shrink-0 text-xs leading-5" />
          <span className="min-w-0 flex-1">
            <span className={cn("mr-1 rounded px-1 py-px text-[0.65rem]", KIND[e.kind].cls)}>
              {KIND[e.kind].label}
            </span>
            <span className="text-xs">{e.title}</span>
            {e.detail && <span className="block truncate text-xs text-muted">{e.detail}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

function useFeed() {
  const q = useEventsFeed();
  const note = q.data?.warnings[0] ?? (q.isError ? "Couldn't load events." : undefined);
  return { q, note };
}

export function EventsWidget({
  settings,
}: {
  settings: { kinds: "all" | "earnings" | "dividends" };
}) {
  const { q, note } = useFeed();
  if (q.isPending) {
    return (
      <WidgetMessage loading>
        Gathering events for your symbols (first load can be slow)…
      </WidgetMessage>
    );
  }
  const events = (q.data?.events ?? []).filter(
    (e) =>
      e.upcoming &&
      (settings.kinds === "all"
        ? ["earnings", "dividend", "split"].includes(e.kind)
        : settings.kinds === "earnings"
          ? e.kind === "earnings"
          : e.kind === "dividend" || e.kind === "split"),
  );
  if (events.length === 0) {
    return (
      <WidgetMessage>{note ?? "Nothing scheduled for your holdings and watchlists."}</WidgetMessage>
    );
  }
  return <FeedList events={events} />;
}

export function FeedWidget({ settings }: { settings: { kinds: "all" | "insiders" | "analysts" } }) {
  const { q, note } = useFeed();
  if (q.isPending) {
    return <WidgetMessage loading>Gathering insider and analyst activity…</WidgetMessage>;
  }
  const events = (q.data?.events ?? [])
    .filter(
      (e) =>
        !e.upcoming &&
        (settings.kinds !== "analysts" && e.kind.startsWith("insider")
          ? true
          : settings.kinds !== "insiders" && e.kind.startsWith("analyst")),
    )
    .reverse();
  if (events.length === 0) {
    return (
      <WidgetMessage>{note ?? "No insider or analyst activity in the last 30 days."}</WidgetMessage>
    );
  }
  return <FeedList events={events} />;
}
