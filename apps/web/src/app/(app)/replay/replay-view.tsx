"use client";

import {
  addDays,
  nyParts,
  REPLAY_SPAN,
  REPLAY_TIMEFRAMES,
  type ReplayTimeframe,
  type ReplayView,
} from "@trading/shared";
import { FastForward, Loader2, Pause, Play, SkipForward, Trash2, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { type ChartLine, type ChartMarker, PriceChart } from "@/components/chart/price-chart";
import { cn } from "@/lib/cn";
import { formatPct, formatPrice, formatSignedUsd, trendClass } from "@/lib/format";
import { useReplay, useReplayMutations, useReplays } from "@/lib/replay";

const SPEEDS = [1, 5, 20] as const;
const input =
  "h-9 w-full rounded-lg border bg-surface-2 px-3 text-sm focus:bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function ReplayPage() {
  const [active, setActive] = useState<string | null>(null);
  return active ? (
    <ReplaySession id={active} onClose={() => setActive(null)} />
  ) : (
    <ReplayStart onOpen={setActive} />
  );
}

function ReplayStart({ onOpen }: { onOpen: (id: string) => void }) {
  const today = nyParts(new Date()).date;
  const [symbol, setSymbol] = useState("SPY");
  const [start, setStart] = useState(addDays(today, -365));
  const [timeframe, setTimeframe] = useState<ReplayTimeframe>("1Day");
  const [cash, setCash] = useState("10000");
  const sessions = useReplays();
  const m = useReplayMutations(null);
  const ids = { s: useId(), d: useId(), t: useId(), c: useId() };

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[22rem_minmax(0,1fr)]">
      <form
        className="space-y-3 rounded-xl border bg-surface p-4"
        onSubmit={(e) => {
          e.preventDefault();
          m.create.mutate(
            { symbol, start, timeframe, startingCash: Number(cash) },
            { onSuccess: (v) => onOpen(v.id) },
          );
        }}
      >
        <h2 className="text-sm font-semibold">New practice replay</h2>
        <p className="text-xs text-muted">
          Pick a past date. The chart hides everything after it; bars then play forward and you
          trade a separate practice account, filled by the same rules as live paper trading.
        </p>
        <div>
          <label htmlFor={ids.s} className="mb-1 block text-xs font-medium text-muted">
            Symbol
          </label>
          <input
            id={ids.s}
            value={symbol}
            onChange={(e) => setSymbol(e.target.value.toUpperCase())}
            maxLength={10}
            required
            className={cn(input, "font-mono uppercase")}
          />
        </div>
        <div>
          <label htmlFor={ids.d} className="mb-1 block text-xs font-medium text-muted">
            Start date
          </label>
          <input
            id={ids.d}
            type="date"
            value={start}
            max={addDays(today, -2)}
            min="2016-01-01"
            onChange={(e) => setStart(e.target.value)}
            required
            className={input}
          />
        </div>
        <div>
          <label htmlFor={ids.t} className="mb-1 block text-xs font-medium text-muted">
            Bars
          </label>
          <select
            id={ids.t}
            value={timeframe}
            onChange={(e) => setTimeframe(e.target.value as ReplayTimeframe)}
            className={input}
          >
            {REPLAY_TIMEFRAMES.map((t) => (
              <option key={t} value={t}>
                {REPLAY_SPAN[t].label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={ids.c} className="mb-1 block text-xs font-medium text-muted">
            Practice cash ($)
          </label>
          <input
            id={ids.c}
            type="number"
            min={1000}
            max={10_000_000}
            step={1000}
            value={cash}
            onChange={(e) => setCash(e.target.value)}
            className={cn(input, "num")}
          />
        </div>
        <button
          type="submit"
          disabled={m.create.isPending}
          className="flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-accent text-sm font-semibold text-accent-fg disabled:opacity-60"
        >
          {m.create.isPending && <Loader2 className="size-4 animate-spin" aria-hidden />}
          Start replay
        </button>
        {m.create.error && (
          <p role="alert" className="text-xs text-down">
            {m.create.error.message}
          </p>
        )}
      </form>

      <section className="rounded-xl border bg-surface" aria-label="Your replays">
        <h2 className="border-b px-4 py-3 text-sm font-semibold">Your replays</h2>
        {sessions.data?.length ? (
          <ul className="divide-y">
            {sessions.data.map((s) => {
              const pnl = s.equity - Number(s.startingCash);
              return (
                <li key={s.id} className="flex items-center gap-3 px-4 py-2 text-sm">
                  <button
                    type="button"
                    onClick={() => onOpen(s.id)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left hover:text-accent"
                  >
                    <span className="w-14 font-mono font-semibold">{s.symbol}</span>
                    <span className="text-xs text-muted">
                      from {s.start} · {REPLAY_SPAN[s.timeframe].label.split(",")[0]}
                    </span>
                    <span
                      className="ml-auto h-1.5 w-20 overflow-hidden rounded-full bg-surface-2"
                      aria-hidden
                    >
                      <span
                        className="block h-full bg-accent"
                        style={{ width: `${Math.round(s.progress * 100)}%` }}
                      />
                    </span>
                    <span className={cn("num w-24 text-right", trendClass(pnl))}>
                      {formatSignedUsd(pnl)}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => m.remove.mutate(s.id)}
                    className="grid size-8 place-items-center rounded-md text-muted hover:text-down"
                    aria-label={`Delete ${s.symbol} replay`}
                  >
                    <Trash2 className="size-4" />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="p-6 text-center text-sm text-muted">
            {sessions.isPending ? "Loading…" : "No replays yet."}
          </p>
        )}
      </section>
    </div>
  );
}

function ReplaySession({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useReplay(id);
  const m = useReplayMutations(id);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const v = q.data;
  const busy = useRef(false);
  const stepRef = useRef(m.step.mutate);
  stepRef.current = m.step.mutate;
  const done = v?.done ?? false;

  // Playback: ask the server for the next bars on a timer; it only ever returns bars up to the
  // cursor. 1× = 1 bar/s, 5× = 5 bars/s, 20× = 20 bars/s (4 bars per request).
  useEffect(() => {
    if (!playing || done) return;
    const perTick = speed === 20 ? 4 : 1;
    const ms = speed === 1 ? 1000 : 200;
    const t = setInterval(() => {
      if (busy.current) return;
      busy.current = true;
      stepRef.current(perTick, {
        onSettled: () => {
          busy.current = false;
        },
      });
    }, ms);
    return () => clearInterval(t);
  }, [playing, speed, done]);

  useEffect(() => {
    if (v?.done) setPlaying(false);
  }, [v?.done]);

  const markers = useMemo<ChartMarker[]>(
    () =>
      (v?.fills ?? []).map((f, i) => ({
        id: `f${i}`,
        t: f.t,
        snap: "before" as const,
        position: f.side === "buy" ? ("belowBar" as const) : ("aboveBar" as const),
        shape: f.side === "buy" ? ("arrowUp" as const) : ("arrowDown" as const),
        text: f.side === "buy" ? "B" : "S",
        tone: f.side === "buy" ? ("accent" as const) : ("warn" as const),
        title: `${f.side === "buy" ? "Bought" : "Sold"} ${Number(f.qty)} @ $${formatPrice(Number(f.price))}`,
      })),
    [v?.fills],
  );
  const lines = useMemo<ChartLine[]>(() => {
    const out: ChartLine[] = [];
    for (const o of v?.orders ?? []) {
      if (o.status !== "open") continue;
      const p = o.limitPrice ?? o.stopPrice;
      if (p) {
        out.push({
          id: o.id,
          price: Number(p),
          label: `${o.side} ${o.type}`,
          tone: o.side === "buy" ? "neutral" : o.type === "stop" ? "down" : "up",
        });
      }
    }
    if (v && Number(v.position.qty) > 0) {
      out.push({
        id: "avg",
        price: Number(v.position.avgCost),
        label: "Avg cost",
        tone: "accent",
        lineStyle: "dotted",
        width: 1,
      });
    }
    return out;
  }, [v]);

  if (q.isPending) return <p className="p-6 text-sm text-muted">Loading replay…</p>;
  if (!v) return <p className="p-6 text-sm text-down">Couldn't load this replay.</p>;

  const last = v.bars.at(-1);
  const pnl = v.equity - Number(v.startingCash);
  const progress =
    v.totalBars > v.startIndex ? (v.bars.length - v.startIndex) / (v.totalBars - v.startIndex) : 1;
  const when = last
    ? new Date(last.t * 1000).toLocaleString("en-US", {
        timeZone: "America/New_York",
        dateStyle: "medium",
        ...(v.timeframe === "1Day" ? {} : { timeStyle: "short" }),
      })
    : "";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-sm text-muted hover:text-text"
        >
          <X className="size-4" aria-hidden /> All replays
        </button>
        <h2 className="font-mono text-xl font-semibold">{v.symbol}</h2>
        <span className="rounded border px-1.5 py-0.5 text-xs text-muted">
          Practice · {REPLAY_SPAN[v.timeframe].label.split(",")[0]}
        </span>
        <span className="text-sm text-muted" aria-live="polite">
          {when}
          {v.done && " · finished"}
        </span>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <section className="rounded-xl border bg-surface" aria-label="Replay chart">
          <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
            <button
              type="button"
              onClick={() => setPlaying(!playing)}
              disabled={v.done}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent px-3 text-sm font-semibold text-accent-fg disabled:opacity-50"
            >
              {playing ? (
                <Pause className="size-4" aria-hidden />
              ) : (
                <Play className="size-4" aria-hidden />
              )}
              {playing ? "Pause" : "Play"}
            </button>
            <button
              type="button"
              onClick={() => m.step.mutate(1)}
              disabled={v.done || playing}
              className="inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-sm disabled:opacity-50"
            >
              <SkipForward className="size-4" aria-hidden /> Next bar
            </button>
            <fieldset className="flex rounded-lg border p-0.5">
              <legend className="sr-only">Speed</legend>
              {SPEEDS.map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={speed === s}
                  onClick={() => setSpeed(s)}
                  className={cn(
                    "inline-flex h-7 items-center gap-0.5 rounded-md px-2 text-xs font-medium",
                    speed === s ? "bg-accent/12 text-accent" : "text-muted hover:text-text",
                  )}
                >
                  {s > 1 && <FastForward className="size-3" aria-hidden />}
                  {s}×
                </button>
              ))}
            </fieldset>
            <span
              className="ml-auto h-1.5 w-32 overflow-hidden rounded-full bg-surface-2"
              role="progressbar"
              aria-label="Replay progress"
              aria-valuenow={Math.round(progress * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span
                className="block h-full bg-accent transition-[width]"
                style={{ width: `${Math.round(progress * 100)}%` }}
              />
            </span>
          </div>
          <PriceChart
            bars={v.bars}
            timeframe={v.timeframe}
            style="candles"
            lines={lines}
            markers={markers}
            className="h-[min(60vh,460px)] min-h-72"
          />
          {m.step.error && (
            <p className="border-t px-3 py-1.5 text-xs text-down">{m.step.error.message}</p>
          )}
        </section>

        <aside className="space-y-4">
          <section className="rounded-xl border bg-surface p-4" aria-label="Practice account">
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <dt className="text-xs text-muted">Equity</dt>
                <dd className="num font-semibold">${formatPrice(v.equity)}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">P&L</dt>
                <dd className={cn("num font-semibold", trendClass(pnl))}>
                  {formatSignedUsd(pnl)}{" "}
                  <span className="text-xs">{formatPct(pnl / Number(v.startingCash))}</span>
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Cash</dt>
                <dd className="num">${formatPrice(Number(v.cash))}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Shares</dt>
                <dd className="num">
                  {Number(v.position.qty)}
                  {Number(v.position.qty) > 0 && (
                    <span className="text-xs text-muted">
                      {" "}
                      @ ${formatPrice(Number(v.position.avgCost))}
                    </span>
                  )}
                </dd>
              </div>
            </dl>
          </section>
          <PracticeTicket view={v} />
          <OrdersAndFills view={v} onCancel={(oid) => m.cancel.mutate(oid)} />
        </aside>
      </div>
    </div>
  );
}

function PracticeTicket({ view }: { view: ReplayView }) {
  const m = useReplayMutations(view.id);
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [type, setType] = useState<"market" | "limit" | "stop">("market");
  const [qty, setQty] = useState("10");
  const [price, setPrice] = useState("");
  const ids = { q: useId(), t: useId(), p: useId() };
  const last = view.bars.at(-1)?.c ?? 0;
  const est = Number(qty) * (type === "market" ? last : Number(price) || last);
  return (
    <form
      className="space-y-3 rounded-xl border bg-surface p-4"
      aria-label="Practice order"
      onSubmit={(e) => {
        e.preventDefault();
        m.order.mutate({
          side,
          type,
          qty: qty.trim(),
          ...(type === "limit" ? { limitPrice: price.trim() } : {}),
          ...(type === "stop" ? { stopPrice: price.trim() } : {}),
        });
      }}
    >
      <div className="grid grid-cols-2 gap-1 rounded-lg bg-surface-2 p-1">
        {(["buy", "sell"] as const).map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={side === s}
            onClick={() => setSide(s)}
            className={cn(
              "h-8 rounded-md text-sm font-semibold capitalize",
              side === s ? (s === "buy" ? "bg-up text-white" : "bg-down text-white") : "text-muted",
            )}
          >
            {s}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label htmlFor={ids.t} className="mb-1 block text-xs text-muted">
            Type
          </label>
          <select
            id={ids.t}
            value={type}
            onChange={(e) => setType(e.target.value as typeof type)}
            className={input}
          >
            <option value="market">Market (next open)</option>
            <option value="limit">Limit</option>
            <option value="stop">Stop</option>
          </select>
        </div>
        <div>
          <label htmlFor={ids.q} className="mb-1 block text-xs text-muted">
            Shares
          </label>
          <input
            id={ids.q}
            inputMode="decimal"
            value={qty}
            onChange={(e) => setQty(e.target.value)}
            className={cn(input, "num")}
          />
        </div>
      </div>
      {type !== "market" && (
        <div>
          <label htmlFor={ids.p} className="mb-1 block text-xs text-muted">
            {type === "limit" ? "Limit price" : "Stop price"}
          </label>
          <input
            id={ids.p}
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            placeholder={last.toFixed(2)}
            className={cn(input, "num")}
          />
        </div>
      )}
      <p className="text-xs text-muted">
        ≈ ${formatPrice(est)} · fills are checked from the next bar on.
      </p>
      <button
        type="submit"
        disabled={view.done || m.order.isPending}
        className="h-9 w-full rounded-lg bg-accent text-sm font-semibold text-accent-fg disabled:opacity-50"
      >
        Place practice order
      </button>
      {m.order.error && (
        <p role="alert" className="text-xs text-down">
          {m.order.error.message}
        </p>
      )}
    </form>
  );
}

function OrdersAndFills({ view, onCancel }: { view: ReplayView; onCancel: (id: string) => void }) {
  const open = view.orders.filter((o) => o.status === "open");
  const rejected = view.orders.filter((o) => o.status === "rejected").slice(-3);
  return (
    <section className="rounded-xl border bg-surface" aria-label="Practice orders and fills">
      <h3 className="border-b px-4 py-2 text-sm font-semibold">Orders & fills</h3>
      <ul className="divide-y text-sm">
        {open.map((o) => (
          <li key={o.id} className="flex items-center gap-2 px-4 py-1.5">
            <span className={o.side === "buy" ? "text-up" : "text-down"}>{o.side}</span>
            <span>
              {Number(o.qty)} {o.type}
              {o.limitPrice && ` @ ${formatPrice(Number(o.limitPrice))}`}
              {o.stopPrice && ` stop ${formatPrice(Number(o.stopPrice))}`}
            </span>
            <button
              type="button"
              onClick={() => onCancel(o.id)}
              className="ml-auto text-xs text-muted hover:text-down"
            >
              Cancel
            </button>
          </li>
        ))}
        {rejected.map((o) => (
          <li key={o.id} className="px-4 py-1.5 text-xs text-down">
            Rejected {o.side} {Number(o.qty)}: {o.reason}
          </li>
        ))}
        {[...view.fills]
          .reverse()
          .slice(0, 12)
          .map((f) => (
            <li key={`${f.orderId}-${f.bar}`} className="flex gap-2 px-4 py-1.5 text-muted">
              <span className={f.side === "buy" ? "text-up" : "text-down"}>
                {f.side === "buy" ? "Bought" : "Sold"}
              </span>
              <span className="num text-text">{Number(f.qty)}</span>
              <span className="num ml-auto">@ ${formatPrice(Number(f.price))}</span>
            </li>
          ))}
        {open.length === 0 && view.fills.length === 0 && rejected.length === 0 && (
          <li className="px-4 py-4 text-center text-xs text-muted">No orders yet.</li>
        )}
      </ul>
    </section>
  );
}
