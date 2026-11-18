"use client";

import * as Popover from "@radix-ui/react-popover";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  type Alert,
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
  BellPlus,
  CalendarRange,
  CandlestickChart,
  FlaskConical,
  LineChart,
  TrendingUp,
} from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { AlertsList, NewAlertForm } from "@/components/alerts/alerts-ui";
import {
  type ChartLine,
  type ChartMarker,
  type ChartStyle,
  type DrawnShape,
  type DrawTool,
  PriceChart,
} from "@/components/chart/price-chart";
import { WatchButton } from "@/components/dashboard/watch-button";
import { BetweenPanel } from "@/components/intel/between-panel";
import {
  buildMarkers,
  buildOverlayLines,
  LayerChips,
  useChartLayers,
} from "@/components/intel/chart-layers";
import { CompanyPanels } from "@/components/intel/company-panels";
import { OrderTicket } from "@/components/trading/order-ticket";
import { FillsTable, OpenOrdersTable } from "@/components/trading/tables";
import { useAlerts, useAmendOrder, useCreateAlert, useUpdateAlert } from "@/lib/alerts";
import { getJson } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatChange, formatPct, formatPrice, formatVolume, trendClass } from "@/lib/format";
import { useAnalysts, useLevels, useStockEvents } from "@/lib/intel";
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
  const symbolAlerts = useAlerts(symbol);
  const chartLines = useMemo(
    () => toChartLines(openOrders.data ?? [], symbolAlerts.data ?? []),
    [openOrders.data, symbolAlerts.data],
  );
  const [tool, setTool] = useState<DrawTool | null>(null);
  const [lineMessage, setLineMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const createAlert = useCreateAlert();
  const updateAlert = useUpdateAlert();
  const amendOrder = useAmendOrder();

  // Esc leaves a drawing tool.
  useEffect(() => {
    if (!tool) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setTool(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tool]);

  const report = (p: Promise<unknown>, ok: string) =>
    p
      .then(() => setLineMessage({ ok: true, text: ok }))
      .catch((err: Error) => setLineMessage({ ok: false, text: err.message }));

  const onDraw = (shape: DrawnShape) => {
    setTool(null);
    if (shape.kind === "price") {
      void report(
        createAlert.mutateAsync({ symbol, kind: "price", price: shape.price.toFixed(2) }),
        `Alert set at $${shape.price.toFixed(2)}.`,
      );
    } else {
      void report(
        createAlert.mutateAsync({
          symbol,
          kind: "trendline",
          anchors: shape.anchors.map((a) => ({ t: a.t, price: a.price.toFixed(2) })),
        }),
        "Trendline alert set.",
      );
    }
  };

  const onLineMove = (line: ChartLine, value: number) => {
    const [kind, id, field] = line.id.split(":");
    if (!id) return;
    if (kind === "order") {
      const price = value.toFixed(2);
      void report(
        amendOrder.mutateAsync(
          field === "stop" ? { id, stopPrice: price } : { id, limitPrice: price },
        ),
        `Order moved to $${price}.`,
      );
    } else if (line.price != null) {
      void report(
        updateAlert.mutateAsync({ id, price: value.toFixed(2) }),
        `Alert moved to $${value.toFixed(2)}.`,
      );
    } else if (line.anchors) {
      const anchors = line.anchors.map((a) => ({
        t: a.t,
        price: Math.max(0.01, a.price + value).toFixed(2),
      }));
      void report(updateAlert.mutateAsync({ id, anchors }), "Trendline moved.");
    }
  };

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

  // Company data layers (market-intel). Events cover the bars on screen plus what's coming up.
  const [layers, toggleLayer] = useChartLayers();
  const eventsFrom = first ? nyParts(new Date(first.t * 1000)).date : null;
  const eventsTo = eventsFrom ? addDays(nyParts(new Date()).date, 120) : null;
  const events = useStockEvents(symbol, eventsFrom, eventsTo);
  const levels = useLevels(symbol, layers.has("levels") || layers.has("channel"));
  const analysts = useAnalysts(symbol, layers.has("targets"));
  const fills = useFills(symbol);
  const markers = useMemo<ChartMarker[]>(
    () => buildMarkers(layers, events.data?.events ?? [], fills.data ?? []),
    [layers, events.data, fills.data],
  );
  const allLines = useMemo(
    () => [...buildOverlayLines(layers, data, levels.data, analysts.data), ...chartLines],
    [layers, data, levels.data, analysts.data, chartLines],
  );
  const eventsInView = useMemo(
    () => (events.data?.events ?? []).filter((e) => !eventsFrom || e.date >= eventsFrom),
    [events.data, eventsFrom],
  );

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
            <WatchButton symbol={symbol} />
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
                <DrawTools value={tool} onChange={setTool} />
                <StyleToggle value={style} onChange={setStyle} />
              </div>
            </div>
            <div className="border-b px-3 py-2">
              <LayerChips
                on={layers}
                toggle={toggleLayer}
                loading={events.isFetching || levels.isFetching}
              />
            </div>
            <div className="relative">
              <PriceChart
                bars={data}
                timeframe={bars.data?.timeframe ?? "5Min"}
                style={style}
                lines={allLines}
                markers={markers}
                tool={tool}
                onDraw={onDraw}
                onLineMove={onLineMove}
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
            <div className="flex flex-wrap items-center gap-x-3 border-t px-3 py-1.5 text-xs text-muted">
              <span>Drag a solid or dashed line to move your order or alert.</span>
              {lineMessage && (
                <span role="status" className={lineMessage.ok ? "text-up" : "text-down"}>
                  {lineMessage.text}
                </span>
              )}
            </div>
          </section>

          <BetweenPanel
            bars={data}
            events={eventsInView}
            fills={fills.data ?? []}
            label={rangeLabel}
          />

          <CompanyPanels
            symbol={symbol}
            events={events.data?.events ?? []}
            eventsMeta={events.data?.meta}
            eventsError={events.error}
          />

          <section aria-label={`${symbol} alerts`} className="rounded-xl border bg-surface">
            <h2 className="border-b px-4 py-3 text-sm font-semibold">Price alerts</h2>
            <NewAlertForm symbol={symbol} lastPrice={snap?.price ?? null} />
            <AlertsList alerts={symbolAlerts.data ?? []} showSymbol={false} />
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
        . Times in US Eastern. Company data from SEC EDGAR and, when enabled in market-intel, Yahoo
        Finance. Not investment advice.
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

/** Working orders and alerts as chart lines. Order lines move the order; alert lines move the alert. */
function toChartLines(orders: Order[], alerts: Alert[]): ChartLine[] {
  const lines: ChartLine[] = [];
  for (const o of orders) {
    if (o.status !== "open" && o.status !== "held") continue;
    const side = o.side === "buy" ? "Buy" : "Sell";
    const waiting = o.status === "held" ? " (after entry)" : "";
    if (o.stopPrice) {
      lines.push({
        id: `order:${o.id}:stop`,
        price: Number(o.stopPrice),
        label: `${side} ${o.type === "trailing_stop" ? "trail" : "stop"}${waiting}`,
        tone: o.side === "sell" ? "down" : "neutral",
        // Trailing stops move with the price, not by hand.
        draggable: o.type !== "trailing_stop",
      });
    }
    if (o.limitPrice && (o.type === "limit" || o.type === "stop_limit")) {
      lines.push({
        id: `order:${o.id}:limit`,
        price: Number(o.limitPrice),
        label: `${side} limit${waiting}`,
        tone: o.side === "sell" ? "up" : "neutral",
        draggable: true,
      });
    }
  }
  for (const a of alerts) {
    if (a.status !== "active") continue;
    const label = `Alert ${a.direction}${a.trigger === "close" ? " (close)" : ""}`;
    if (a.kind === "price" && a.price) {
      lines.push({
        id: `alert:${a.id}`,
        price: Number(a.price),
        label,
        tone: "accent",
        draggable: true,
      });
    } else if (a.anchors) {
      lines.push({
        id: `alert:${a.id}`,
        anchors: a.anchors.map((p) => ({ t: p.t, price: Number(p.price) })),
        label,
        tone: "accent",
        draggable: true,
      });
    }
  }
  return lines;
}

function DrawTools({
  value,
  onChange,
}: {
  value: DrawTool | null;
  onChange: (t: DrawTool | null) => void;
}) {
  const tools: { id: DrawTool; label: string; Icon: typeof BellPlus }[] = [
    { id: "alert", label: "Alert line: click a price on the chart", Icon: BellPlus },
    { id: "trendline", label: "Trendline alert: click two points", Icon: TrendingUp },
  ];
  return (
    <fieldset className="flex rounded-md border p-0.5">
      <legend className="sr-only">Drawing tools</legend>
      {tools.map(({ id, label, Icon }) => (
        <button
          key={id}
          type="button"
          aria-pressed={value === id}
          title={label}
          onClick={() => onChange(value === id ? null : id)}
          className={cn(
            "grid size-7 place-items-center rounded",
            value === id ? "bg-accent/15 text-accent" : "text-muted hover:text-text",
          )}
        >
          <Icon className="size-4" aria-hidden />
          <span className="sr-only">{label}</span>
        </button>
      ))}
    </fieldset>
  );
}
