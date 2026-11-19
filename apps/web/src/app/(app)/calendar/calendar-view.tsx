"use client";

import {
  addDays,
  type Calendar,
  type CalendarDay,
  earlyClose,
  marketHoliday,
  nyParts,
  nyTime,
} from "@trading/shared";
import {
  ArrowLeftRight,
  BellRing,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Coins,
  LineChart,
  Loader2,
  NotebookPen,
  PanelsTopLeft,
  Trash2,
  X,
} from "lucide-react";
import Link from "next/link";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { EquityChart } from "@/components/chart/equity-chart";
import { changeTint } from "@/components/dashboard/bits";
import { useCalendar, useCalendarDay, useNoteMutations } from "@/lib/calendar";
import { cn } from "@/lib/cn";
import { formatPct, formatPrice, formatSignedUsd, trendClass } from "@/lib/format";

type View = "calendar" | "graph" | "mixed";
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const monthLabel = new Intl.DateTimeFormat("en-US", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const dayLabel = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const shortDay = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const timeET = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
  timeZone: "America/New_York",
});
const utc = (d: string) => new Date(`${d}T00:00:00Z`);

function monthRange(month: string) {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const from = `${month}-01`;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from, to: `${month}-${String(last).padStart(2, "0")}` };
}
function shiftMonth(month: string, by: number) {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + by, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
const compactUsd = (n: number) => {
  const a = Math.abs(n);
  const s =
    a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a >= 1e4 ? `${(a / 1e3).toFixed(1)}K` : a.toFixed(0);
  return `${n > 0 ? "+" : n < 0 ? "−" : ""}$${s}`;
};

/** Everything that happened on each date, for icons and the drawer. */
function indexByDate(cal: Calendar | undefined) {
  const map = new Map<
    string,
    {
      day?: CalendarDay;
      fills: Calendar["fills"];
      events: Calendar["events"];
      cash: Calendar["cash"];
      notifications: Calendar["notifications"];
      notes: Calendar["notes"];
    }
  >();
  const get = (d: string) => {
    let v = map.get(d);
    if (!v) {
      v = { fills: [], events: [], cash: [], notifications: [], notes: [] };
      map.set(d, v);
    }
    return v;
  };
  if (!cal) return map;
  for (const d of cal.days) get(d.date).day = d;
  for (const f of cal.fills) get(f.date).fills.push(f);
  for (const e of cal.events) get(e.date).events.push(e);
  for (const c of cal.cash) get(c.date).cash.push(c);
  for (const n of cal.notifications) get(n.date).notifications.push(n);
  for (const n of cal.notes) get(n.date).notes.push(n);
  return map;
}
type DayInfo = ReturnType<typeof indexByDate> extends Map<string, infer V> ? V : never;

export function CalendarView() {
  const today = nyParts(new Date()).date;
  const [month, setMonth] = useState(today.slice(0, 7));
  const [view, setView] = useState<View>("calendar");
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const { from, to } = monthRange(month);
  const cal = useCalendar(from, to);
  const byDate = useMemo(() => indexByDate(cal.data), [cal.data]);
  const days = cal.data?.days ?? [];

  const total = days.reduce((a, d) => a + d.pnl, 0);
  const wins = days.filter((d) => d.pnl > 0.005).length;
  const losses = days.filter((d) => d.pnl < -0.005).length;
  const best = days.reduce<CalendarDay | null>((b, d) => (!b || d.pnl > b.pnl ? d : b), null);
  const worst = days.reduce<CalendarDay | null>((b, d) => (!b || d.pnl < b.pnl ? d : b), null);
  const startEq = days[0]?.startEquity;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setMonth(shiftMonth(month, -1))}
            className="grid size-8 place-items-center rounded-lg glass text-muted hover:text-text"
            aria-label="Previous month"
          >
            <ChevronLeft className="size-4" />
          </button>
          <h2 className="w-40 text-center text-sm font-semibold" aria-live="polite">
            {monthLabel.format(utc(from))}
          </h2>
          <button
            type="button"
            onClick={() => setMonth(shiftMonth(month, 1))}
            disabled={month >= today.slice(0, 7)}
            className="grid size-8 place-items-center rounded-lg glass text-muted hover:text-text disabled:opacity-40"
            aria-label="Next month"
          >
            <ChevronRight className="size-4" />
          </button>
          {month !== today.slice(0, 7) && (
            <button
              type="button"
              onClick={() => setMonth(today.slice(0, 7))}
              className="ml-1 h-8 rounded-lg px-2 text-xs text-accent glass-ghost"
            >
              This month
            </button>
          )}
        </div>
        <fieldset className="ml-auto flex rounded-lg glass-track p-0.5">
          <legend className="sr-only">View</legend>
          {(
            [
              ["calendar", "Calendar", CalendarDays],
              ["graph", "Graph", LineChart],
              ["mixed", "Mixed", PanelsTopLeft],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              aria-pressed={view === id}
              onClick={() => setView(id)}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium",
                view === id ? "glass-tint" : "text-muted hover:text-text",
              )}
            >
              <Icon className="size-3.5" aria-hidden />
              {label}
            </button>
          ))}
        </fieldset>
      </div>

      <dl className="grid grid-cols-2 overflow-hidden rounded-xl glass-panel text-sm sm:grid-cols-5">
        <Stat
          label="Month P&L"
          value={formatSignedUsd(total)}
          cls={trendClass(total)}
          sub={startEq ? formatPct(total / startEq) : undefined}
        />
        <Stat label="Up / down days" value={`${wins} / ${losses}`} />
        <Stat
          label="Best day"
          value={best ? formatSignedUsd(best.pnl) : "—"}
          cls={trendClass(best?.pnl)}
          sub={best ? shortDay.format(utc(best.date)) : undefined}
        />
        <Stat
          label="Worst day"
          value={worst ? formatSignedUsd(worst.pnl) : "—"}
          cls={trendClass(worst?.pnl)}
          sub={worst ? shortDay.format(utc(worst.date)) : undefined}
        />
        <Stat label="Trades" value={String(cal.data?.fills.length ?? 0)} />
      </dl>

      {cal.isError && (
        <p role="alert" className="rounded-lg border border-down/40 bg-down/10 p-3 text-sm">
          Couldn't load the calendar. Retrying…
        </p>
      )}
      {cal.data?.warnings.map((w) => (
        <p key={w} className="text-xs text-muted">
          {w}
        </p>
      ))}

      <div
        className={cn(
          "transition-opacity",
          cal.isFetching && cal.isPlaceholderData && "opacity-60",
        )}
      >
        {cal.isPending ? (
          <p className="flex items-center gap-2 p-6 text-sm text-muted">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Loading…
          </p>
        ) : view === "calendar" ? (
          <MonthGrid
            from={from}
            to={to}
            today={today}
            byDate={byDate}
            onPick={setSelected}
            hover={hover}
            onHover={setHover}
          />
        ) : view === "graph" ? (
          <GraphView
            days={days}
            byDate={byDate}
            onPick={setSelected}
            hover={hover}
            onHover={setHover}
          />
        ) : (
          <MixedView
            key={from}
            days={days}
            byDate={byDate}
            onPick={setSelected}
            hover={hover}
            onHover={setHover}
          />
        )}
      </div>

      {selected && (
        <DayDrawer date={selected} info={byDate.get(selected)} onClose={() => setSelected(null)} />
      )}
    </div>
  );
}

function Stat({
  label,
  value,
  cls,
  sub,
}: {
  label: string;
  value: string;
  cls?: string;
  sub?: string;
}) {
  return (
    <div className="px-3 py-2">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={cn("num font-semibold", cls)}>{value}</dd>
      {sub && <dd className="num text-xs text-muted">{sub}</dd>}
    </div>
  );
}

function DayIcons({ info }: { info: DayInfo | undefined }) {
  if (!info) return null;
  const earnings = info.events.filter((e) => e.kind === "earnings");
  const divs =
    info.events.filter((e) => e.kind === "dividend" || e.kind === "split").length +
    info.cash.filter((c) => c.kind === "dividend").length;
  const alerts = info.notifications.filter((n) => n.kind === "alert").length;
  const items: [ReactNode, string][] = [];
  if (info.fills.length)
    items.push([
      <span key="t" className="inline-flex items-center gap-0.5">
        <ArrowLeftRight className="size-3" aria-hidden />
        {info.fills.length}
      </span>,
      `${info.fills.length} trade(s)`,
    ]);
  if (earnings.length)
    items.push([
      <span key="e" className="font-semibold">
        E
      </span>,
      `Earnings: ${earnings.map((e) => e.symbol).join(", ")}`,
    ]);
  if (divs) items.push([<Coins key="d" className="size-3" aria-hidden />, "Dividend or split"]);
  if (alerts)
    items.push([<BellRing key="a" className="size-3" aria-hidden />, `${alerts} alert(s) fired`]);
  if (info.notes.length)
    items.push([
      <NotebookPen key="n" className="size-3" aria-hidden />,
      `${info.notes.length} note(s)`,
    ]);
  return (
    <span className="flex flex-wrap gap-1">
      {items.map(([icon, title]) => (
        <span
          key={title}
          title={title}
          className="inline-flex items-center gap-0.5 rounded bg-surface/80 px-1 text-[0.65rem] text-muted"
        >
          {icon}
          <span className="sr-only">{title}</span>
        </span>
      ))}
    </span>
  );
}

function MonthGrid({
  from,
  to,
  today,
  byDate,
  onPick,
  hover,
  onHover,
}: {
  from: string;
  to: string;
  today: string;
  byDate: Map<string, DayInfo>;
  onPick: (d: string) => void;
  hover: string | null;
  onHover: (d: string | null) => void;
}) {
  const lead = utc(from).getUTCDay();
  const cells: (string | null)[] = Array.from({ length: lead }, () => null);
  for (let d = from; d <= to; d = addDays(d, 1)) cells.push(d);
  while (cells.length % 7) cells.push(null);
  return (
    <div className="overflow-hidden rounded-xl glass-panel">
      <div className="grid grid-cols-7 border-b text-center text-xs text-muted" aria-hidden>
        {WEEKDAYS.map((w) => (
          <div key={w} className="py-1.5">
            {w}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7">
        {cells.map((d, i) => {
          if (!d)
            return (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: blank padding cells have no identity
                key={`pad-${i}`}
                className="min-h-20 border-r border-b bg-surface-2/40 last:border-r-0 sm:min-h-24"
              />
            );
          const info = byDate.get(d);
          const day = info?.day;
          const future = d > today;
          const holiday = marketHoliday(d);
          const early = holiday ? null : earlyClose(d);
          return (
            <button
              key={d}
              type="button"
              onClick={() => onPick(d)}
              onMouseEnter={() => onHover(d)}
              onMouseLeave={() => onHover(null)}
              style={changeTint(day ? (day.pnlPct ?? 0) * 4 : null)}
              className={cn(
                "flex min-h-20 flex-col items-stretch gap-1 border-r border-b p-1.5 text-left transition-shadow hover:z-10 hover:shadow-[inset_0_0_0_2px_var(--accent)] focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-accent sm:min-h-24 [&:nth-child(7n)]:border-r-0",
                future && "text-muted",
                hover === d && "shadow-[inset_0_0_0_2px_var(--accent)]",
              )}
              aria-label={`${dayLabel.format(utc(d))}${holiday ? `, market closed (${holiday})` : ""}${early ? ", early close 13:00" : ""}${day ? `, ${formatSignedUsd(day.pnl)}` : ""}`}
            >
              <span
                className={cn(
                  "text-xs",
                  d === today &&
                    "grid size-5 place-items-center rounded-full bg-accent text-accent-fg font-semibold",
                )}
              >
                {Number(d.slice(8))}
              </span>
              {day && (
                <span className={cn("num text-xs font-semibold sm:text-sm", trendClass(day.pnl))}>
                  {compactUsd(day.pnl)}
                </span>
              )}
              {holiday && (
                <span className="truncate text-[0.65rem] text-muted" title={holiday}>
                  Closed · {holiday}
                </span>
              )}
              {early && (
                <span className="truncate text-[0.65rem] text-muted" title={early}>
                  Closes 13:00
                </span>
              )}
              <span className="mt-auto hidden sm:block">
                <DayIcons info={info} />
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Daily P&L bars with hover, click and (optionally) brushing to select a range of days. */
function PnlBars({
  days,
  byDate,
  hover,
  onHover,
  onPick,
  selection,
  onSelect,
  height = 180,
}: {
  days: CalendarDay[];
  byDate: Map<string, DayInfo>;
  hover: string | null;
  onHover: (d: string | null) => void;
  onPick: (d: string) => void;
  selection?: [number, number] | null;
  onSelect?: (s: [number, number] | null) => void;
  height?: number;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const drag = useRef<{ start: number; moved: boolean } | null>(null);
  if (days.length === 0) {
    return (
      <p className="p-6 text-center text-sm text-muted">No account history in this month yet.</p>
    );
  }
  const max = Math.max(1, ...days.map((d) => Math.abs(d.pnl)));
  const w = 100 / days.length;
  const mid = height / 2;
  const indexAt = (clientX: number) => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return 0;
    return Math.min(
      days.length - 1,
      Math.max(0, Math.floor(((clientX - r.left) / r.width) * days.length)),
    );
  };
  return (
    <svg
      ref={ref}
      viewBox={`0 0 100 ${height}`}
      preserveAspectRatio="none"
      className="h-[180px] w-full touch-none select-none"
      role="img"
      aria-label="Daily profit and loss"
      onPointerMove={(e) => {
        const i = indexAt(e.clientX);
        onHover(days[i]?.date ?? null);
        if (drag.current && onSelect && i !== drag.current.start) {
          drag.current.moved = true;
          onSelect([Math.min(drag.current.start, i), Math.max(drag.current.start, i)]);
        }
      }}
      onPointerLeave={() => onHover(null)}
      onPointerDown={(e) => {
        (e.target as Element).setPointerCapture?.(e.pointerId);
        drag.current = { start: indexAt(e.clientX), moved: false };
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        drag.current = null;
        if (!d) return;
        if (!d.moved) {
          onSelect?.(null);
          const day = days[indexAt(e.clientX)];
          if (day) onPick(day.date);
        }
      }}
    >
      <line
        x1="0"
        x2="100"
        y1={mid}
        y2={mid}
        stroke="var(--border)"
        strokeWidth="1"
        vectorEffect="non-scaling-stroke"
      />
      {selection && (
        <rect
          x={selection[0] * w}
          y="0"
          width={(selection[1] - selection[0] + 1) * w}
          height={height}
          fill="var(--accent)"
          opacity="0.1"
        />
      )}
      {days.map((d, i) => {
        const h = (Math.abs(d.pnl) / max) * (mid - 12);
        const info = byDate.get(d.date);
        const marked = info && (info.events.length || info.fills.length || info.notes.length);
        return (
          <g key={d.date}>
            {hover === d.date && (
              <rect x={i * w} y="0" width={w} height={height} fill="var(--text)" opacity="0.06" />
            )}
            <rect
              x={i * w + w * 0.15}
              y={d.pnl >= 0 ? mid - h : mid}
              width={w * 0.7}
              height={Math.max(h, 0.5)}
              fill={d.pnl >= 0 ? "var(--up)" : "var(--down)"}
              opacity={hover && hover !== d.date ? 0.5 : 0.9}
            />
            {marked ? (
              <circle cx={i * w + w / 2} cy={height - 4} r="1.2" fill="var(--accent)" />
            ) : null}
            <title>{`${shortDay.format(utc(d.date))}: ${formatSignedUsd(d.pnl)}`}</title>
          </g>
        );
      })}
    </svg>
  );
}

function GraphView({
  days,
  byDate,
  onPick,
  hover,
  onHover,
}: {
  days: CalendarDay[];
  byDate: Map<string, DayInfo>;
  onPick: (d: string) => void;
  hover: string | null;
  onHover: (d: string | null) => void;
}) {
  const [mode, setMode] = useState<"equity" | "pnl">("equity");
  const points = useMemo(
    () =>
      days.map((d) => ({
        t: Math.floor(nyTime(d.date, 16).getTime() / 1000),
        equity: d.endEquity,
      })),
    [days],
  );
  return (
    <section className="rounded-xl glass-panel p-3">
      <div className="mb-2 flex gap-1">
        {(["equity", "pnl"] as const).map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={mode === m}
            onClick={() => setMode(m)}
            className={cn(
              "rounded-md px-2 py-0.5 text-xs font-medium",
              mode === m ? "glass-tint" : "text-muted hover:text-text",
            )}
          >
            {m === "equity" ? "Equity curve" : "Daily P&L"}
          </button>
        ))}
      </div>
      {mode === "equity" ? (
        points.length > 1 ? (
          <EquityChart points={points} intraday={false} className="h-64" />
        ) : (
          <p className="p-6 text-center text-sm text-muted">Not enough days for a curve yet.</p>
        )
      ) : (
        <PnlBars days={days} byDate={byDate} hover={hover} onHover={onHover} onPick={onPick} />
      )}
      <p className="mt-2 text-xs text-muted">
        Dots mark days with trades, events or notes. Click a day for details.
      </p>
    </section>
  );
}

function MixedView({
  days,
  byDate,
  onPick,
  hover,
  onHover,
}: {
  days: CalendarDay[];
  byDate: Map<string, DayInfo>;
  onPick: (d: string) => void;
  hover: string | null;
  onHover: (d: string | null) => void;
}) {
  const [selection, setSelection] = useState<[number, number] | null>(null);
  const sel = selection ? days.slice(selection[0], selection[1] + 1) : [];
  const selPnl = sel.reduce((a, d) => a + d.pnl, 0);
  const selTrades = sel.reduce((a, d) => a + (byDate.get(d.date)?.fills.length ?? 0), 0);
  return (
    <section className="rounded-xl glass-panel">
      <div className="p-3">
        <PnlBars
          days={days}
          byDate={byDate}
          hover={hover}
          onHover={onHover}
          onPick={onPick}
          selection={selection}
          onSelect={setSelection}
        />
      </div>
      <ul className="flex overflow-x-auto border-t" aria-label="Days">
        {days.map((d, i) => {
          const inSel = selection && i >= selection[0] && i <= selection[1];
          return (
            <li key={d.date} className="flex min-w-16 flex-1 border-r last:border-r-0">
              <button
                type="button"
                onClick={() => onPick(d.date)}
                onMouseEnter={() => onHover(d.date)}
                onMouseLeave={() => onHover(null)}
                style={changeTint((d.pnlPct ?? 0) * 4)}
                className={cn(
                  "flex w-full flex-col items-center gap-0.5 px-1 py-2 text-center",
                  hover === d.date && "shadow-[inset_0_0_0_2px_var(--accent)]",
                  inSel && "outline-2 -outline-offset-2 outline-accent/60",
                )}
              >
                <span className="text-[0.65rem] text-muted">{shortDay.format(utc(d.date))}</span>
                <span className={cn("num text-xs font-semibold", trendClass(d.pnl))}>
                  {compactUsd(d.pnl)}
                </span>
                <DayIcons info={byDate.get(d.date)} />
              </button>
            </li>
          );
        })}
      </ul>
      <p className="px-3 py-2 text-xs text-muted" aria-live="polite">
        {selection && sel.length > 0 ? (
          <>
            {shortDay.format(utc(sel[0]?.date as string))} –{" "}
            {shortDay.format(utc(sel.at(-1)?.date as string))}:{" "}
            <span className={cn("num font-semibold", trendClass(selPnl))}>
              {formatSignedUsd(selPnl)}
            </span>
            {sel[0]?.startEquity ? ` (${formatPct(selPnl / sel[0].startEquity)})` : ""} over{" "}
            {sel.length} days, {selTrades} trades.{" "}
            <button
              type="button"
              className="text-accent hover:underline"
              onClick={() => setSelection(null)}
            >
              Clear
            </button>
          </>
        ) : (
          "Drag across the bars to total a range of days; hover either part to highlight the other."
        )}
      </p>
    </section>
  );
}

function DayDrawer({
  date,
  info,
  onClose,
}: {
  date: string;
  info: DayInfo | undefined;
  onClose: () => void;
}) {
  const detail = useCalendarDay(date);
  const { create, remove } = useNoteMutations();
  const [body, setBody] = useState("");
  const [symbol, setSymbol] = useState("");
  const noteId = useId();
  const symId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const day = info?.day;

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const points = detail.data?.points ?? [];
  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <button
        type="button"
        aria-label="Close day details"
        className="absolute inset-0 bg-black/20"
        onClick={onClose}
        tabIndex={-1}
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={dayLabel.format(utc(date))}
        className="relative flex h-full w-full max-w-md flex-col overflow-y-auto glass-pop"
      >
        <header className="sticky top-0 flex items-center justify-between bg-(--pop-bg) px-4 py-3 backdrop-blur-xl">
          <h2 className="text-sm font-semibold">{dayLabel.format(utc(date))}</h2>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="grid size-8 place-items-center rounded-lg text-muted glass-ghost hover:text-text"
            aria-label="Close"
          >
            <X className="size-4" />
          </button>
        </header>
        <div className="space-y-5 p-4">
          {day ? (
            <dl className="grid grid-cols-3 gap-3 text-sm">
              <div>
                <dt className="text-xs text-muted">Start</dt>
                <dd className="num font-medium">${formatPrice(day.startEquity)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">{day.live ? "Now" : "End"}</dt>
                <dd className="num font-medium">${formatPrice(day.endEquity)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">P&L</dt>
                <dd className={cn("num font-medium", trendClass(day.pnl))}>
                  {formatSignedUsd(day.pnl)}{" "}
                  <span className="text-xs">{formatPct(day.pnlPct)}</span>
                </dd>
              </div>
            </dl>
          ) : (
            <p className="text-sm text-muted">No account activity recorded this day.</p>
          )}
          {points.length > 1 && <EquityChart points={points} intraday className="h-36" />}

          <DrawerSection title="Trades" empty="No trades." items={info?.fills ?? []}>
            {(f) => (
              <li key={f.id} className="flex gap-2 py-1.5 text-sm">
                <span className="num w-16 text-xs leading-5 text-muted">
                  {timeET.format(new Date(f.at))}
                </span>
                <span className={f.side === "buy" ? "text-up" : "text-down"}>
                  {f.side === "buy" ? "Bought" : "Sold"}
                </span>
                <span className="num">{f.qty.replace(/\.?0+$/, "")}</span>
                <Link
                  href={`/stocks/${f.symbol}`}
                  className="font-mono font-semibold hover:text-accent"
                >
                  {f.symbol}
                </Link>
                <span className="num ml-auto text-muted">@ ${formatPrice(Number(f.price))}</span>
              </li>
            )}
          </DrawerSection>

          <DrawerSection
            title="Events"
            empty="No earnings, dividends or splits for your symbols."
            items={info?.events ?? []}
          >
            {(e, i) => (
              <li key={i} className="py-1.5 text-sm">
                <Link
                  href={`/stocks/${e.symbol}`}
                  className="mr-2 font-mono font-semibold hover:text-accent"
                >
                  {e.symbol}
                </Link>
                {e.title}
                {e.detail && <span className="block text-xs text-muted">{e.detail}</span>}
              </li>
            )}
          </DrawerSection>

          {(info?.cash.length ?? 0) > 0 && (
            <DrawerSection title="Cash" empty="" items={info?.cash ?? []}>
              {(c, i) => (
                <li key={i} className="flex justify-between py-1.5 text-sm">
                  <span className="capitalize">
                    {c.kind.replace("_", " ")}
                    {c.note ? ` · ${c.note}` : ""}
                  </span>
                  <span className="num">${formatPrice(Number(c.amount))}</span>
                </li>
              )}
            </DrawerSection>
          )}

          {(info?.notifications.length ?? 0) > 0 && (
            <DrawerSection title="Alerts & notices" empty="" items={info?.notifications ?? []}>
              {(n, i) => (
                <li key={i} className="py-1.5 text-sm">
                  {n.link ? (
                    <Link href={n.link} className="font-medium hover:text-accent">
                      {n.title}
                    </Link>
                  ) : (
                    <span className="font-medium">{n.title}</span>
                  )}
                  <span className="block text-xs text-muted">{n.body}</span>
                </li>
              )}
            </DrawerSection>
          )}

          <section>
            <h3 className="mb-1 text-xs font-semibold tracking-wide text-muted uppercase">Notes</h3>
            <ul>
              {(info?.notes ?? []).map((n) => (
                <li key={n.id} className="group flex gap-2 py-1.5 text-sm">
                  <span className="min-w-0 flex-1 whitespace-pre-wrap">
                    {n.symbol && <span className="mr-1 font-mono font-semibold">{n.symbol}</span>}
                    {n.body}
                  </span>
                  <button
                    type="button"
                    onClick={() => remove.mutate(n.id)}
                    className="grid size-7 shrink-0 place-items-center rounded glass-ghost text-muted hover:text-down"
                    aria-label="Delete note"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
            <form
              className="mt-2 space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!body.trim()) return;
                create.mutate(
                  { date, body: body.trim(), symbol: symbol.trim() ? symbol.trim() : null },
                  {
                    onSuccess: () => {
                      setBody("");
                      setSymbol("");
                    },
                  },
                );
              }}
            >
              <label htmlFor={noteId} className="sr-only">
                New note
              </label>
              <textarea
                id={noteId}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                rows={2}
                maxLength={2000}
                placeholder="Add a note for this day…"
                className="w-full rounded-lg border bg-surface-2 px-3 py-2 text-sm focus:bg-surface focus:outline-none focus-visible:border-accent focus-visible:ring-1 focus-visible:ring-accent"
              />
              <div className="flex gap-2">
                <label htmlFor={symId} className="sr-only">
                  Symbol (optional)
                </label>
                <input
                  id={symId}
                  value={symbol}
                  onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                  placeholder="Symbol (optional)"
                  maxLength={10}
                  className="h-8 w-36 rounded-lg border bg-surface-2 px-2 font-mono text-xs uppercase"
                />
                <button
                  type="submit"
                  disabled={create.isPending || !body.trim()}
                  className="ml-auto h-8 rounded-lg glass-tint px-3 text-sm font-semibold disabled:opacity-50"
                >
                  Save note
                </button>
              </div>
              {create.error && (
                <p role="alert" className="text-xs text-down">
                  {create.error.message}
                </p>
              )}
            </form>
          </section>
        </div>
      </aside>
    </div>
  );
}

function DrawerSection<T>({
  title,
  empty,
  items,
  children,
}: {
  title: string;
  empty: string;
  items: T[];
  children: (item: T, i: number) => ReactNode;
}) {
  return (
    <section>
      <h3 className="mb-1 text-xs font-semibold tracking-wide text-muted uppercase">{title}</h3>
      {items.length === 0 ? (
        <p className="text-sm text-muted">{empty}</p>
      ) : (
        <ul>{items.map(children)}</ul>
      )}
    </section>
  );
}
