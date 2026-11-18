"use client";

import type { Watchlist } from "@trading/shared";
import { Plus, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useId, useMemo, useState } from "react";
import { cn } from "@/lib/cn";
import {
  useMovers,
  useNews,
  useSnapshots,
  useSparklines,
  useWatchlistMutations,
  useWatchlists,
} from "@/lib/dashboard";
import { formatPct, formatPrice, formatVolume } from "@/lib/format";
import { usePortfolio } from "@/lib/trading";
import { changeTint, PriceChange, Sparkline, SymbolLink, WidgetMessage } from "./bits";

// --- Watchlist -----------------------------------------------------------------------------

export function WatchlistWidget({
  settings,
  onSettings,
}: {
  settings: { listId: string | null };
  onSettings: (s: { listId: string | null }) => void;
}) {
  const lists = useWatchlists();
  const m = useWatchlistMutations();
  const list: Watchlist | undefined =
    lists.data?.find((l) => l.id === settings.listId) ?? lists.data?.[0];
  const symbols = list?.symbols ?? [];
  const snaps = useSnapshots(symbols);
  const sparks = useSparklines(symbols);
  const [adding, setAdding] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [naming, setNaming] = useState(false);
  const [newName, setNewName] = useState("");
  const [confirming, setConfirming] = useState(false);
  const selectId = useId();
  const addId = useId();

  if (lists.isPending) return <WidgetMessage loading>Loading…</WidgetMessage>;
  if (!list) return <WidgetMessage>Couldn't load your watchlists.</WidgetMessage>;

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const symbol = adding.trim().toUpperCase();
    if (!symbol) return;
    m.addSymbol
      .mutateAsync({ id: list.id, symbol })
      .then(() => {
        setAdding("");
        setError(null);
      })
      .catch((err: Error) => setError(err.message));
  };

  return (
    <div className="flex h-full flex-col">
      {naming ? (
        <form
          className="flex items-center gap-1 border-b px-3 py-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            const name = newName.trim();
            if (!name) return;
            m.create
              .mutateAsync(name)
              .then((l) => {
                onSettings({ listId: l.id });
                setNaming(false);
                setNewName("");
              })
              .catch((err: Error) => setError(err.message));
          }}
        >
          <label htmlFor={selectId} className="sr-only">
            New watchlist name
          </label>
          <input
            id={selectId}
            // biome-ignore lint/a11y/noAutofocus: the user just asked to type a name
            autoFocus
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setNaming(false)}
            maxLength={40}
            placeholder="New list name"
            className="h-7 min-w-0 flex-1 rounded-md bg-surface-2 px-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <button type="submit" className="h-7 rounded-md px-2 text-xs font-medium text-accent">
            Create
          </button>
          <button
            type="button"
            onClick={() => setNaming(false)}
            className="grid size-7 place-items-center rounded-md text-muted hover:text-text"
            aria-label="Cancel"
          >
            <X className="size-3.5" />
          </button>
        </form>
      ) : (
        <div className="flex items-center gap-1 border-b px-3 py-1.5">
          <label htmlFor={selectId} className="sr-only">
            Watchlist
          </label>
          <select
            id={selectId}
            value={list.id}
            onChange={(e) => {
              setConfirming(false);
              if (e.target.value === "__new") setNaming(true);
              else onSettings({ listId: e.target.value });
            }}
            className="h-7 min-w-0 flex-1 rounded-md bg-transparent text-sm font-medium"
          >
            {lists.data?.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name} ({l.symbols.length})
              </option>
            ))}
            <option value="__new">+ New watchlist…</option>
          </select>
          {(lists.data?.length ?? 0) > 1 &&
            (confirming ? (
              <button
                type="button"
                onClick={() => {
                  m.remove.mutate(list.id);
                  onSettings({ listId: null });
                  setConfirming(false);
                }}
                onBlur={() => setConfirming(false)}
                className="h-7 rounded-md bg-down/10 px-2 text-xs font-medium text-down"
              >
                Delete “{list.name}”?
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setConfirming(true)}
                className="grid size-7 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-down"
                aria-label={`Delete watchlist ${list.name}`}
              >
                <Trash2 className="size-3.5" />
              </button>
            ))}
        </div>
      )}
      <ul className="min-h-0 flex-1 divide-y overflow-y-auto">
        {symbols.length === 0 && (
          <li className="p-4 text-center text-sm text-muted">Add a symbol below.</li>
        )}
        {symbols.map((s) => {
          const snap = snaps.data?.[s];
          return (
            <li key={s} className="group flex items-center gap-2 px-3 py-1.5 text-sm">
              <SymbolLink symbol={s} className="w-16 shrink-0" />
              <Sparkline values={sparks.data?.[s]} className="min-w-0 flex-1" width={80} />
              <PriceChange price={snap?.price} pct={snap?.changePct} className="w-20" />
              <button
                type="button"
                onClick={() => m.removeSymbol.mutate({ id: list.id, symbol: s })}
                className="grid size-6 place-items-center rounded text-muted opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:text-down focus:opacity-100"
                aria-label={`Remove ${s} from ${list.name}`}
              >
                <X className="size-3.5" />
              </button>
            </li>
          );
        })}
      </ul>
      <form onSubmit={add} className="flex items-center gap-1 border-t px-3 py-1.5">
        <label htmlFor={addId} className="sr-only">
          Add symbol
        </label>
        <input
          id={addId}
          value={adding}
          onChange={(e) => setAdding(e.target.value.toUpperCase())}
          placeholder="Add symbol"
          maxLength={10}
          className="h-7 min-w-0 flex-1 rounded-md bg-surface-2 px-2 font-mono text-xs uppercase focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <button
          type="submit"
          className="grid size-7 place-items-center rounded-md text-accent hover:bg-accent/10"
          aria-label="Add"
        >
          <Plus className="size-4" />
        </button>
      </form>
      {error && (
        <p role="alert" className="px-3 pb-2 text-xs text-down">
          {error}
        </p>
      )}
    </div>
  );
}

// --- Shortcuts -----------------------------------------------------------------------------

export function ShortcutsWidget({ settings }: { settings: { symbols: string[] } }) {
  const snaps = useSnapshots(settings.symbols);
  if (settings.symbols.length === 0) {
    return <WidgetMessage>Pick symbols in this widget's settings.</WidgetMessage>;
  }
  return (
    <div className="grid h-full auto-rows-fr grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-2 overflow-y-auto p-3">
      {settings.symbols.map((s) => {
        const snap = snaps.data?.[s];
        return (
          <Link
            key={s}
            href={`/stocks/${encodeURIComponent(s)}`}
            style={changeTint(snap?.changePct)}
            className="flex min-h-16 flex-col justify-between rounded-lg border p-2 transition-transform hover:-translate-y-0.5"
          >
            <span className="font-mono text-sm font-semibold">{s}</span>
            <span className="num text-sm">
              {snap ? formatPrice(snap.price) : "—"}{" "}
              <span className="text-xs">{formatPct(snap?.changePct)}</span>
            </span>
          </Link>
        );
      })}
    </div>
  );
}

// --- Movers --------------------------------------------------------------------------------

const MOVER_TABS = [
  { id: "gainers", label: "Gainers" },
  { id: "losers", label: "Losers" },
  { id: "active", label: "Most active" },
] as const;
export type MoverTab = (typeof MOVER_TABS)[number]["id"];

export function MoversWidget({
  settings,
  onSettings,
}: {
  settings: { tab: MoverTab };
  onSettings: (s: { tab: MoverTab }) => void;
}) {
  const q = useMovers();
  const rows =
    settings.tab === "active"
      ? (q.data?.mostActive ?? []).map((r) => ({ symbol: r.symbol, value: r.volume }))
      : ((settings.tab === "gainers" ? q.data?.gainers : q.data?.losers) ?? []);
  const activeSymbols = settings.tab === "active" ? rows.map((r) => r.symbol) : [];
  const snaps = useSnapshots(activeSymbols);
  return (
    <div className="flex h-full flex-col">
      <div role="tablist" aria-label="Movers" className="flex gap-1 border-b px-2 py-1.5">
        {MOVER_TABS.map((t) => (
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
      {q.isPending ? (
        <WidgetMessage loading>Loading…</WidgetMessage>
      ) : q.isError ? (
        <WidgetMessage>Movers are unavailable right now.</WidgetMessage>
      ) : rows.length === 0 ? (
        <WidgetMessage>Nothing yet today.</WidgetMessage>
      ) : (
        <ul className="min-h-0 flex-1 divide-y overflow-y-auto">
          {rows.map((r) => {
            const snap = snaps.data?.[r.symbol];
            return (
              <li key={r.symbol} className="flex items-center gap-2 px-3 py-1.5 text-sm">
                <SymbolLink symbol={r.symbol} className="flex-1" />
                {"changePct" in r ? (
                  <PriceChange price={r.price} pct={r.changePct} />
                ) : (
                  <>
                    <span className="num text-xs text-muted">{formatVolume(r.value)} sh</span>
                    <PriceChange price={snap?.price} pct={snap?.changePct} className="w-20" />
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {q.data?.source === "sample" && (
        <p className="border-t px-3 py-1 text-[0.7rem] text-muted">Sample data</p>
      )}
    </div>
  );
}

// --- Heatmap -------------------------------------------------------------------------------

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Squarified treemap (Bruls et al.) of weights into a unit square, in percent. */
export function squarify(weights: number[]): Rect[] {
  const total = weights.reduce((a, b) => a + b, 0);
  if (!total) return weights.map(() => ({ x: 0, y: 0, w: 0, h: 0 }));
  const order = weights.map((w, i) => ({ i, a: (w / total) * 10_000 })).sort((a, b) => b.a - a.a);
  const out: Rect[] = new Array(weights.length);
  let box = { x: 0, y: 0, w: 100, h: 100 };
  let row: typeof order = [];
  const worst = (r: typeof order, side: number) => {
    const s = r.reduce((a, b) => a + b.a, 0);
    const mx = Math.max(...r.map((x) => x.a));
    const mn = Math.min(...r.map((x) => x.a));
    return Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn));
  };
  const layout = (r: typeof order) => {
    const s = r.reduce((a, b) => a + b.a, 0);
    const horizontal = box.w >= box.h; // lay the row along the short side
    const side = horizontal ? box.h : box.w;
    const thick = s / side;
    let off = 0;
    for (const it of r) {
      const len = it.a / thick;
      out[it.i] = horizontal
        ? { x: box.x, y: box.y + off, w: thick, h: len }
        : { x: box.x + off, y: box.y, w: len, h: thick };
      off += len;
    }
    box = horizontal
      ? { x: box.x + thick, y: box.y, w: box.w - thick, h: box.h }
      : { x: box.x, y: box.y + thick, w: box.w, h: box.h - thick };
  };
  for (const it of order) {
    const side = Math.min(box.w, box.h);
    if (row.length === 0 || worst([...row, it], side) <= worst(row, side)) {
      row.push(it);
    } else {
      layout(row);
      row = [it];
    }
  }
  if (row.length) layout(row);
  return out;
}

export function HeatmapWidget({ settings }: { settings: { source: "holdings" | "watchlist" } }) {
  const portfolio = usePortfolio();
  const lists = useWatchlists();
  const watchSymbols = useMemo(
    () => [...new Set((lists.data ?? []).flatMap((l) => l.symbols))].slice(0, 40),
    [lists.data],
  );
  const snaps = useSnapshots(settings.source === "watchlist" ? watchSymbols : []);

  const tiles =
    settings.source === "holdings"
      ? (portfolio.data?.positions ?? [])
          .filter((p) => (p.marketValue ?? 0) > 0)
          .map((p) => ({ symbol: p.symbol, weight: p.marketValue ?? 0, pct: p.dayChangePct }))
      : watchSymbols.map((s) => ({
          symbol: s,
          weight: 1,
          pct: snaps.data?.[s]?.changePct ?? null,
        }));

  if (portfolio.isPending && settings.source === "holdings") {
    return <WidgetMessage loading>Loading…</WidgetMessage>;
  }
  if (tiles.length === 0) {
    return (
      <WidgetMessage>
        {settings.source === "holdings"
          ? "No positions yet. Buy something to see your heatmap."
          : "Your watchlists are empty."}
      </WidgetMessage>
    );
  }
  const rects = squarify(tiles.map((t) => t.weight));
  return (
    <div className="relative h-full w-full overflow-hidden p-2">
      <div className="relative h-full w-full">
        {tiles.map((t, i) => {
          const r = rects[i] as Rect;
          const big = r.w * r.h > 200;
          return (
            <Link
              key={t.symbol}
              href={`/stocks/${encodeURIComponent(t.symbol)}`}
              title={`${t.symbol} ${formatPct(t.pct)}`}
              style={{
                left: `${r.x}%`,
                top: `${r.y}%`,
                width: `${r.w}%`,
                height: `${r.h}%`,
                ...changeTint(t.pct),
              }}
              className="absolute flex flex-col items-center justify-center overflow-hidden border-2 border-surface text-center hover:brightness-110"
            >
              <span className={cn("font-mono font-semibold", big ? "text-sm" : "text-[0.65rem]")}>
                {t.symbol}
              </span>
              {big && <span className="num text-xs">{formatPct(t.pct)}</span>}
            </Link>
          );
        })}
      </div>
    </div>
  );
}

// --- Market pulse --------------------------------------------------------------------------

const PULSE_NAMES: Record<string, string> = {
  SPY: "S&P 500",
  QQQ: "Nasdaq 100",
  DIA: "Dow 30",
  IWM: "Russell 2000",
  TLT: "20y+ Treasuries",
  IEF: "7–10y Treasuries",
  GLD: "Gold",
  SLV: "Silver",
  USO: "Oil",
  UUP: "US dollar",
  VIXY: "VIX futures",
  IBIT: "Bitcoin",
};

export function PulseWidget({ settings }: { settings: { symbols: string[] } }) {
  const snaps = useSnapshots(settings.symbols);
  const sparks = useSparklines(settings.symbols);
  return (
    <div className="h-full overflow-y-auto">
      <ul className="divide-y">
        {settings.symbols.map((s) => {
          const snap = snaps.data?.[s];
          return (
            <li key={s} className="flex items-center gap-2 px-3 py-1.5 text-sm">
              <span className="min-w-0 flex-1">
                <SymbolLink symbol={s} />
                {PULSE_NAMES[s] && (
                  <span className="ml-2 truncate text-xs text-muted">{PULSE_NAMES[s]}</span>
                )}
              </span>
              <Sparkline values={sparks.data?.[s]} width={56} />
              <PriceChange price={snap?.price} pct={snap?.changePct} className="w-20" />
            </li>
          );
        })}
      </ul>
      <p className="px-3 py-1.5 text-[0.7rem] text-muted">
        ETF proxies for indices, rates, commodities and crypto.
      </p>
    </div>
  );
}

// --- News ----------------------------------------------------------------------------------

const ago = (iso: string) => {
  const m = Math.max(0, (Date.now() - Date.parse(iso)) / 60_000);
  if (m < 60) return `${Math.floor(m)}m`;
  if (m < 1440) return `${Math.floor(m / 60)}h`;
  return `${Math.floor(m / 1440)}d`;
};

export function NewsWidget({
  settings,
}: {
  settings: { scope: "holdings" | "watchlists" | "market" };
}) {
  const portfolio = usePortfolio();
  const lists = useWatchlists();
  const symbols =
    settings.scope === "holdings"
      ? (portfolio.data?.positions ?? []).map((p) => p.symbol)
      : settings.scope === "watchlists"
        ? [...new Set((lists.data ?? []).flatMap((l) => l.symbols))].slice(0, 30)
        : [];
  const waiting =
    (settings.scope === "holdings" && portfolio.isPending) ||
    (settings.scope === "watchlists" && lists.isPending);
  const q = useNews(symbols);

  if (waiting || q.isPending) return <WidgetMessage loading>Loading…</WidgetMessage>;
  if (q.isError) return <WidgetMessage>News is unavailable right now.</WidgetMessage>;
  if (settings.scope === "holdings" && symbols.length === 0) {
    return <WidgetMessage>No positions yet; switch this widget to market news.</WidgetMessage>;
  }
  if (q.data.length === 0) {
    return <WidgetMessage>No headlines (sample data has no news).</WidgetMessage>;
  }
  return (
    <ul className="h-full divide-y overflow-y-auto">
      {q.data.map((n) => (
        <li key={n.id} className="px-3 py-2">
          <a
            href={n.url}
            target="_blank"
            rel="noreferrer"
            className="text-sm leading-snug font-medium hover:text-accent"
          >
            {n.headline}
          </a>
          <p className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted">
            <span>{n.source}</span>
            <span>{ago(n.createdAt)} ago</span>
            {n.symbols.slice(0, 4).map((s) => (
              <SymbolLink key={s} symbol={s} className="text-xs font-medium text-muted" />
            ))}
          </p>
        </li>
      ))}
    </ul>
  );
}
