"use client";

import {
  type Bar,
  type ChartEvent,
  type Fill,
  nyOffsetMs,
  type StockAnalysts,
  type StockLevels,
} from "@trading/shared";
import { useEffect, useState } from "react";
import type { ChartLine, ChartMarker } from "@/components/chart/price-chart";
import { cn } from "@/lib/cn";
import { formatPrice } from "@/lib/format";

export const LAYERS = [
  { id: "trades", label: "Your trades", hint: "B/S arrows at your fill prices" },
  { id: "earnings", label: "Earnings", hint: "E: green beat, red miss" },
  { id: "dividends", label: "Dividends & splits", hint: "D and S markers" },
  { id: "analysts", label: "Analysts", hint: "Upgrade ▲ / downgrade ▼" },
  { id: "insiders", label: "Insiders", hint: "Open-market buys and sells; bigger = more $" },
  { id: "levels", label: "Support/resistance", hint: "Auto levels from a year of daily bars" },
  { id: "channel", label: "Trend channel", hint: "Regression channel over recent bars" },
  { id: "targets", label: "Price targets", hint: "Analyst low / mean / high" },
] as const;
export type LayerId = (typeof LAYERS)[number]["id"];

const DEFAULT_ON: LayerId[] = ["trades", "earnings", "dividends", "levels"];
const KEY = "chart-layers";

/** Enabled layers, remembered per browser. */
export function useChartLayers() {
  const [on, setOn] = useState<Set<LayerId>>(() => new Set(DEFAULT_ON));
  useEffect(() => {
    try {
      const saved = localStorage.getItem(KEY);
      if (saved != null) {
        const ids = new Set<string>(LAYERS.map((l) => l.id));
        setOn(new Set(saved.split(",").filter((s): s is LayerId => ids.has(s))));
      }
    } catch {
      // storage unavailable: keep defaults
    }
  }, []);
  const toggle = (id: LayerId) =>
    setOn((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(KEY, [...next].join(","));
      } catch {
        // ignore
      }
      return next;
    });
  return [on, toggle] as const;
}

export function LayerChips({
  on,
  toggle,
  loading,
}: {
  on: Set<LayerId>;
  toggle: (id: LayerId) => void;
  loading?: boolean;
}) {
  return (
    <fieldset className="flex flex-wrap items-center gap-1.5">
      <legend className="sr-only">Chart layers</legend>
      {LAYERS.map((l) => {
        const active = on.has(l.id);
        return (
          <button
            key={l.id}
            type="button"
            aria-pressed={active}
            title={l.hint}
            onClick={() => toggle(l.id)}
            className={cn(
              "rounded-full border px-2.5 py-0.5 text-xs transition-colors",
              active
                ? "border-accent/40 bg-accent/10 text-accent"
                : "text-muted hover:border-text/30 hover:text-text",
            )}
          >
            {l.label}
          </button>
        );
      })}
      {loading && <span className="text-xs text-muted">Loading company data…</span>}
    </fieldset>
  );
}

/** Midnight New York time of a YYYY-MM-DD date, in Unix seconds (= the daily bar's timestamp). */
export function nyMidnight(date: string): number {
  const utc = Date.parse(`${date}T00:00:00Z`);
  return Math.round((utc - nyOffsetMs(utc + 12 * 3_600_000)) / 1000);
}

const insiderSize = (value: number | null) =>
  value && value > 0 ? Math.min(2.5, Math.max(0.6, 1 + Math.log10(value / 250_000))) : 1;

const usd = (v: number) =>
  v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(0)}K` : `$${v}`;

export function buildMarkers(
  layers: Set<LayerId>,
  events: ChartEvent[],
  fills: Fill[],
): ChartMarker[] {
  const out: ChartMarker[] = [];
  for (const [i, e] of events.entries()) {
    if (e.upcoming) continue;
    const base = {
      id: `ev:${i}`,
      t: nyMidnight(e.date),
      title: `${e.date} · ${e.title}${e.detail ? ` — ${e.detail}` : ""}`,
    };
    if (e.kind === "earnings" && layers.has("earnings")) {
      out.push({
        ...base,
        position: "belowBar",
        shape: "circle",
        text: "E",
        tone: e.value == null ? "neutral" : e.value >= 0 ? "up" : "down",
      });
    } else if (e.kind === "dividend" && layers.has("dividends")) {
      out.push({ ...base, position: "belowBar", shape: "circle", text: "D", tone: "neutral" });
    } else if (e.kind === "split" && layers.has("dividends")) {
      out.push({ ...base, position: "belowBar", shape: "square", text: "S", tone: "accent" });
    } else if (e.kind === "analyst_up" && layers.has("analysts")) {
      out.push({ ...base, position: "belowBar", shape: "arrowUp", text: "", tone: "up" });
    } else if (e.kind === "analyst_down" && layers.has("analysts")) {
      out.push({ ...base, position: "aboveBar", shape: "arrowDown", text: "", tone: "down" });
    } else if (e.kind === "insider_buy" && layers.has("insiders")) {
      out.push({
        ...base,
        position: "belowBar",
        shape: "circle",
        text: "I",
        tone: "up",
        size: insiderSize(e.value),
      });
    } else if (e.kind === "insider_sell" && layers.has("insiders")) {
      out.push({
        ...base,
        position: "aboveBar",
        shape: "circle",
        text: "I",
        tone: "down",
        size: insiderSize(e.value),
      });
    }
  }
  if (layers.has("trades")) {
    for (const f of fills) {
      const buy = f.side === "buy";
      const qty = f.qty.replace(/\.?0+$/, "");
      out.push({
        id: `fill:${f.id}`,
        t: Math.floor(Date.parse(f.createdAt) / 1000),
        snap: "before",
        position: buy ? "belowBar" : "aboveBar",
        shape: buy ? "arrowUp" : "arrowDown",
        text: buy ? "B" : "S",
        tone: buy ? "accent" : "warn",
        title: `You ${buy ? "bought" : "sold"} ${qty} @ $${formatPrice(Number(f.price))} (${usd(Number(f.amount))})`,
      });
    }
  }
  return out;
}

export function buildOverlayLines(
  layers: Set<LayerId>,
  bars: Bar[],
  levels: StockLevels | undefined,
  analysts: StockAnalysts | undefined,
): ChartLine[] {
  const out: ChartLine[] = [];
  if (layers.has("levels") && levels) {
    for (const [i, l] of levels.levels.entries()) {
      out.push({
        id: `level:${i}`,
        price: l.price,
        label: `${l.kind === "support" ? "S" : "R"} ×${l.touches}${l.broken ? " (broken)" : ""}`,
        tone: l.kind === "support" ? "up" : "down",
        lineStyle: "dotted",
        width: l.strength >= 0.66 ? 2 : 1,
        axisLabel: false,
      });
    }
  }
  const first = bars[0];
  const last = bars.at(-1);
  if (layers.has("channel") && levels?.channel && first && last && first.t < last.t) {
    const ch = levels.channel;
    for (const [name, line] of [
      ["upper", ch.upper],
      ["middle", ch.middle],
      ["lower", ch.lower],
    ] as const) {
      const [a, b] = line;
      if (!a || !b) continue;
      const ta = Date.parse(a.t) / 1000;
      const tb = Date.parse(b.t) / 1000;
      if (tb <= ta) continue;
      // Clip to the bars on screen so the line never stretches the time axis.
      const start = Math.max(ta, first.t);
      const end = last.t;
      if (end <= start) continue;
      const at = (t: number) => a.price + ((b.price - a.price) * (t - ta)) / (tb - ta);
      out.push({
        id: `channel:${name}`,
        anchors: [
          { t: start, price: at(start) },
          { t: end, price: at(end) },
        ],
        label: name === "middle" ? `Channel ${ch.direction}` : "",
        tone: "neutral",
        lineStyle: name === "middle" ? "dotted" : "dashed",
        width: 1,
        axisLabel: false,
      });
    }
  }
  const t = analysts?.targets;
  if (layers.has("targets") && t) {
    for (const [key, value] of [
      ["low", t.low],
      ["mean", t.mean],
      ["high", t.high],
    ] as const) {
      if (value == null) continue;
      out.push({
        id: `target:${key}`,
        price: value,
        label: `Target ${key}`,
        tone: "accent",
        lineStyle: key === "mean" ? "dashed" : "dotted",
        width: 1,
        axisLabel: key === "mean",
      });
    }
  }
  return out;
}
