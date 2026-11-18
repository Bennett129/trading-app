"use client";

import * as Popover from "@radix-ui/react-popover";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  type Asset,
  addDays,
  barsResponseSchema,
  CHART_RANGES,
  type ChartRange,
  type DataSource,
  HISTORY_START,
  nyParts,
  type Order,
  snapshotsResponseSchema,
} from "@trading/shared";
import {
  AlertTriangle,
  CalendarRange,
  CandlestickChart,
  FlaskConical,
  LineChart,
} from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { type ChartLine, type ChartStyle, PriceChart } from "@/components/chart/price-chart";
import { ComingSoon } from "@/components/page-header";
import { OrderTicket } from "@/components/trading/order-ticket";
import { FillsTable, OpenOrdersTable } from "@/components/trading/tables";
import { getJson } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatChange, formatPct, formatPrice, formatVolume, trendClass } from "@/lib/format";
import { useFills, useOrders, usePortfolio } from "@/lib/trading";

type RangeState = { range: ChartRange } | { range: "custom"; from: string; to: string };

const RANGE_LABEL: Record<ChartRange, string> = {
  "1D": "today",
  "1W": "past week",
  "1M": "past month",
  "6M": "past 6 months",
  "1Y": "past year",
  ALL: "all time",
};

function useLocalStorage<T extends string>(key: string, initial: T, allowed: readonly T[]) {
  // Start from the default so server and client render the same, then apply the saved value.
  const [value, setValue] = useState<T>(initial);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once on mount
  useEffect(() => {
    try {
      const v = localStorage.getItem(key) as T | null;
      if (v && allowed.includes(v)) setValue(v);
    } catch {
      // Storage unavailable: keep the default.
    }
  }, [key]);
  const set = (v: T) => {
    setValue(v);
    try {
      localStorage.setItem(key, v);
    } catch {
      // Storage unavailable (private mode): keep it in memory only.
    }
  };
  return [value, set] as const;
}

export function StockView({ asset, source }: { asset: Asset; source: DataSource }) {
  const [range, setRange] = useState<RangeState>({ range: "1D" });
  const [style, setStyle] = useLocalStorage<ChartStyle>("chart-style", "area", ["area", "candles"]);
  const symbol = asset.symbol;
  const openOrders = useOrders("open", symbol);
  const orderLines = useMemo(() => toChartLines(openOrders.data ?? []), [openOrders.data]);

  const snapshot = useQuery({
    queryKey: ["snapshot", symbol],
    queryFn: ({ signal }) =>
      getJson(
        `/api/market/snapshots?symbols=${encodeURIComponent(symbol)}`,
        snapshotsResponseSchema,
        {
          signal,
        },
      ),
    refetchInterval: 15_000,
    select: (d) => d.snapshots[symbol] ?? null,
  });

  const params = new URLSearchParams(
    range.range === "custom"
      ? { range: "custom", from: range.from, to: range.to }
      : { range: range.range },
  );
  const bars = useQuery({
    queryKey: ["bars", symbol, params.toString()],
    queryFn: ({ signal }) =>
      getJson(`/api/market/bars/${encodeURIComponent(symbol)}?${params}`, barsResponseSchema, {
        signal,
      }),
    placeholderData: keepPreviousData,
    refetchInterval: range.range === "1D" ? 60_000 : false,
  });

  const snap = snapshot.data;
  const data = bars.data?.bars ?? [];
  const first = data[0];
  const last = data.at(-1);

  // Today: change vs the previous close. Other ranges: first open to last close.
  const rangeChange =
    range.range === "1D"
      ? { abs: snap?.change ?? null, pct: snap?.changePct ?? null }
      : first && last
        ? { abs: last.c - first.o, pct: (last.c - first.o) / first.o }
        : { abs: null, pct: null };
  const rangeLabel =
    range.range === "custom" ? `${range.from} → ${range.to}` : RANGE_LABEL[range.range];

  return (
    <div className="space-y-4">
      {source === "sample" && (
        <div
          role="note"
          className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm"
        >
          <FlaskConical
            className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400"
            aria-hidden
          />
          <p>
            <span className="font-medium">Sample data.</span>{" "}
            <span className="text-muted">
              Prices are synthetic until Alpaca keys are added to the API's <code>.env</code>.
            </span>
          </p>
        </div>
      )}

      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="font-mono text-2xl font-semibold tracking-tight">{symbol}</h1>
            <span className="rounded border px-1.5 py-0.5 text-[0.7rem] text-muted">
              {asset.exchange}
            </span>
          </div>
          <p className="truncate text-sm text-muted">{asset.name}</p>
        </div>
        <div className="text-right" aria-live="polite">
          <p className="num text-3xl font-semibold tracking-tight">
            {snap ? `$${formatPrice(snap.price)}` : snapshot.isError ? "—" : "…"}
          </p>
          <p className={cn("num text-sm font-medium", trendClass(rangeChange.pct))}>
            {formatChange(rangeChange.abs)} ({formatPct(rangeChange.pct)})
            <span className="ml-1 font-normal text-muted">{rangeLabel}</span>
          </p>
        </div>
      </header>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-4">
          <section className="rounded-xl border bg-surface" aria-label={`${symbol} price chart`}>
            <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
              <RangeTabs value={range} onChange={setRange} />
              <div className="ml-auto flex items-center gap-1">
                <StyleToggle value={style} onChange={setStyle} />
              </div>
            </div>
            <div className="relative">
              <PriceChart
                bars={data}
                timeframe={bars.data?.timeframe ?? "5Min"}
                style={style}
                lines={orderLines}
                className={cn(
                  "h-[min(60vh,440px)] min-h-72 transition-opacity",
                  bars.isFetching && "opacity-70",
                )}
              />
              {bars.isError ? (
                <Overlay>
                  <AlertTriangle className="size-5 text-down" aria-hidden />
                  Couldn't load prices. They'll retry automatically.
                </Overlay>
              ) : bars.isSuccess && data.length === 0 ? (
                <Overlay>No trading data for this range.</Overlay>
              ) : null}
            </div>
          </section>

          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-(--border) text-sm sm:grid-cols-3 2xl:grid-cols-6">
            <Stat label="Open" value={formatPrice(snap?.open)} />
            <Stat label="High" value={formatPrice(snap?.high)} />
            <Stat label="Low" value={formatPrice(snap?.low)} />
            <Stat label="Prev close" value={formatPrice(snap?.prevClose)} />
            <Stat label="Volume" value={formatVolume(snap?.volume)} />
            <Stat
              label="Bid / Ask"
              value={
                snap?.bid && snap.ask ? `${formatPrice(snap.bid)} / ${formatPrice(snap.ask)}` : "—"
              }
            />
          </dl>
        </div>
        <aside className="space-y-4">
          <OrderTicket asset={asset} lastPrice={snap?.price ?? null} />
          <PositionCard symbol={symbol} />
        </aside>
      </div>

      <SymbolActivity symbol={symbol} />

      <ComingSoon
        phase="Coming next on this page"
        items={[
          "Alert, stop and trend lines drawn on the chart (phase 5)",
          "Earnings, dividend, insider and analyst markers (phase 6)",
          "Auto support/resistance and company data panels (phase 6)",
        ]}
      />
      <p className="text-xs text-muted">
        {source === "alpaca"
          ? "Prices from IEX via Alpaca; may differ from consolidated quotes. "
          : ""}
        Charts by{" "}
        <a
          href="https://www.tradingview.com/"
          className="underline"
          target="_blank"
          rel="noreferrer"
        >
          TradingView
        </a>
        . Times in US Eastern.
      </p>
    </div>
  );
}

function Overlay({ children }: { children: React.ReactNode }) {
  return (
    <div className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-muted">
      {children}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-surface px-3 py-2">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="num font-medium">{value}</dd>
    </div>
  );
}

function RangeTabs({ value, onChange }: { value: RangeState; onChange: (r: RangeState) => void }) {
  const name = useId();
  return (
    <div className="flex items-center gap-1">
      <fieldset className="flex">
        <legend className="sr-only">Chart range</legend>
        {CHART_RANGES.map((r) => (
          <label key={r} className="cursor-pointer">
            <input
              type="radio"
              name={name}
              className="peer sr-only"
              checked={value.range === r}
              onChange={() => onChange({ range: r })}
            />
            <span
              className={cn(
                "block rounded-md px-2.5 py-1 text-xs font-semibold transition-colors",
                "peer-focus-visible:outline-2 peer-focus-visible:outline-accent",
                value.range === r ? "bg-accent/12 text-accent" : "text-muted hover:text-text",
              )}
            >
              {r === "ALL" ? "All" : r}
            </span>
          </label>
        ))}
      </fieldset>
      <CustomRange value={value} onApply={onChange} />
    </div>
  );
}

function CustomRange({ value, onApply }: { value: RangeState; onApply: (r: RangeState) => void }) {
  const today = nyParts(new Date()).date;
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(value.range === "custom" ? value.from : addDays(today, -90));
  const [to, setTo] = useState(value.range === "custom" ? value.to : today);
  const fromId = useId();
  const toId = useId();
  const valid = from >= HISTORY_START && from <= to && to <= today;
  const active = value.range === "custom";

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-pressed={active}
          className={cn(
            "inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold",
            active ? "bg-accent/12 text-accent" : "text-muted hover:text-text",
          )}
        >
          <CalendarRange className="size-3.5" aria-hidden />
          {active ? `${value.from} → ${value.to}` : "Custom"}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={8}
          className="z-50 w-72 space-y-3 rounded-xl border bg-surface p-4 shadow-xl"
        >
          <p className="text-sm font-medium">Custom range</p>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor={fromId} className="mb-1 block text-xs text-muted">
                From
              </label>
              <input
                id={fromId}
                type="date"
                min={HISTORY_START}
                max={today}
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                className="h-9 w-full rounded-lg border bg-surface-2 px-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor={toId} className="mb-1 block text-xs text-muted">
                To
              </label>
              <input
                id={toId}
                type="date"
                min={HISTORY_START}
                max={today}
                value={to}
                onChange={(e) => setTo(e.target.value)}
                className="h-9 w-full rounded-lg border bg-surface-2 px-2 text-sm"
              />
            </div>
          </div>
          {!valid && <p className="text-xs text-down">Pick a start before the end, up to today.</p>}
          <button
            type="button"
            disabled={!valid}
            onClick={() => {
              onApply({ range: "custom", from, to });
              setOpen(false);
            }}
            className="h-9 w-full rounded-lg bg-accent text-sm font-semibold text-accent-fg disabled:opacity-50"
          >
            Apply
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function StyleToggle({
  value,
  onChange,
}: {
  value: ChartStyle;
  onChange: (s: ChartStyle) => void;
}) {
  const options: { id: ChartStyle; label: string; Icon: typeof LineChart }[] = [
    { id: "area", label: "Line", Icon: LineChart },
    { id: "candles", label: "Candles", Icon: CandlestickChart },
  ];
  return (
    <fieldset className="flex rounded-md border p-0.5">
      <legend className="sr-only">Chart style</legend>
      {options.map(({ id, label, Icon }) => (
        <button
          key={id}
          type="button"
          aria-pressed={value === id}
          title={label}
          onClick={() => onChange(id)}
          className={cn(
            "grid size-7 place-items-center rounded",
            value === id ? "bg-surface-2 text-text" : "text-muted hover:text-text",
          )}
        >
          <Icon className="size-4" aria-hidden />
          <span className="sr-only">{label}</span>
        </button>
      ))}
    </fieldset>
  );
}

function PositionCard({ symbol }: { symbol: string }) {
  const { data } = usePortfolio();
  const pos = data?.positions.find((p) => p.symbol === symbol);
  if (!pos) return null;
  const qty = pos.qty.replace(/\.?0+$/, "");
  return (
    <section aria-label={`Your ${symbol} position`} className="rounded-xl border bg-surface p-4">
      <h2 className="mb-3 text-sm font-semibold">Your position</h2>
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <div>
          <dt className="text-xs text-muted">Shares</dt>
          <dd className="num font-medium">{qty}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Avg cost</dt>
          <dd className="num font-medium">${formatPrice(Number(pos.avgCost))}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Market value</dt>
          <dd className="num font-medium">
            {pos.marketValue != null ? `$${formatPrice(pos.marketValue)}` : "—"}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Total return</dt>
          <dd className={cn("num font-medium", trendClass(pos.unrealizedPnl))}>
            {formatChange(pos.unrealizedPnl)} ({formatPct(pos.unrealizedPct)})
          </dd>
        </div>
      </dl>
    </section>
  );
}

function SymbolActivity({ symbol }: { symbol: string }) {
  const open = useOrders("open", symbol);
  const fills = useFills(symbol);
  if (!open.data?.length && !fills.data?.length) return null;
  return (
    <div className="grid gap-4 2xl:grid-cols-2">
      <section aria-label={`Open ${symbol} orders`} className="rounded-xl border bg-surface">
        <h2 className="border-b px-4 py-3 text-sm font-semibold">Open orders</h2>
        <OpenOrdersTable orders={open.data ?? []} showSymbol={false} />
      </section>
      <section aria-label={`${symbol} trades`} className="rounded-xl border bg-surface">
        <h2 className="border-b px-4 py-3 text-sm font-semibold">Your trades</h2>
        <FillsTable fills={fills.data ?? []} showSymbol={false} />
      </section>
    </div>
  );
}

/** Working orders as chart lines: stops in the loss colour, profit-taking sells in the gain colour. */
function toChartLines(orders: Order[]): ChartLine[] {
  const lines: ChartLine[] = [];
  for (const o of orders) {
    if (o.status !== "open") continue;
    const side = o.side === "buy" ? "Buy" : "Sell";
    if (o.stopPrice) {
      lines.push({
        price: Number(o.stopPrice),
        label: `${side} ${o.type === "trailing_stop" ? "trail" : "stop"}`,
        tone: o.side === "sell" ? "down" : "neutral",
      });
    }
    if (o.limitPrice && o.type === "limit") {
      lines.push({
        price: Number(o.limitPrice),
        label: `${side} limit`,
        tone: o.side === "sell" ? "up" : "neutral",
      });
    }
  }
  return lines;
}
