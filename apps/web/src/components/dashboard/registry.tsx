"use client";

import {
  type Dashboard,
  EQUITY_RANGES,
  type LayoutItem,
  SYMBOL_RE,
  type WidgetInstance,
  type WidgetType,
} from "@trading/shared";
import type { ComponentType } from "react";
import { z } from "zod";
import {
  AlertsWidget,
  EventsWidget,
  FeedWidget,
  PerformanceWidget,
  PositionsWidget,
} from "./widgets-account";
import {
  HeatmapWidget,
  MoversWidget,
  NewsWidget,
  PulseWidget,
  ShortcutsWidget,
  WatchlistWidget,
} from "./widgets-market";

const symbols = (fallback: string[]) =>
  z
    .array(z.string().regex(SYMBOL_RE))
    .max(24)
    .default(fallback)
    .describe("Symbols (comma-separated)");

/**
 * Every widget: a zod schema for its settings (the settings form is generated from it, and it
 * cleans whatever was saved), its default and minimum size, and the component.
 */
export interface WidgetDef<S extends z.ZodObject = z.ZodObject> {
  title: string;
  description: string;
  schema: S;
  defaultSize: { w: number; h: number };
  minSize: { w: number; h: number };
  // biome-ignore lint/suspicious/noExplicitAny: each widget has its own settings type
  Component: ComponentType<{ settings: any; onSettings: (s: any) => void }>;
}

function def<S extends z.ZodObject>(d: WidgetDef<S>): WidgetDef<S> {
  return d;
}

export const WIDGETS: Record<WidgetType, WidgetDef> = {
  watchlist: def({
    title: "Watchlist",
    description: "Your lists with live prices and today's sparkline",
    schema: z.object({ listId: z.string().nullable().default(null) }),
    defaultSize: { w: 4, h: 9 },
    minSize: { w: 3, h: 5 },
    Component: WatchlistWidget,
  }),
  shortcuts: def({
    title: "Shortcuts",
    description: "Pinned tiles that open a stock",
    schema: z.object({ symbols: symbols(["SPY", "QQQ", "AAPL", "NVDA", "MSFT", "TSLA"]) }),
    defaultSize: { w: 4, h: 4 },
    minSize: { w: 2, h: 3 },
    Component: ShortcutsWidget,
  }),
  performance: def({
    title: "Portfolio performance",
    description: "Account value over time",
    schema: z.object({
      range: z.enum(EQUITY_RANGES).default("1M").describe("Default range"),
    }),
    defaultSize: { w: 8, h: 7 },
    minSize: { w: 3, h: 5 },
    Component: PerformanceWidget,
  }),
  movers: def({
    title: "Trending",
    description: "Top gainers, losers and most active today",
    schema: z.object({
      tab: z.enum(["gainers", "losers", "active"]).default("gainers").describe("Show"),
    }),
    defaultSize: { w: 4, h: 7 },
    minSize: { w: 3, h: 5 },
    Component: MoversWidget,
  }),
  heatmap: def({
    title: "Heatmap",
    description: "Today's moves, sized by position value",
    schema: z.object({
      source: z.enum(["holdings", "watchlist"]).default("holdings").describe("Symbols from"),
    }),
    defaultSize: { w: 4, h: 6 },
    minSize: { w: 3, h: 4 },
    Component: HeatmapWidget,
  }),
  events: def({
    title: "Upcoming events",
    description: "Earnings, ex-dividend dates and splits for your symbols",
    schema: z.object({
      kinds: z.enum(["all", "earnings", "dividends"]).default("all").describe("Show"),
    }),
    defaultSize: { w: 4, h: 6 },
    minSize: { w: 3, h: 4 },
    Component: EventsWidget,
  }),
  feed: def({
    title: "Insiders & analysts",
    description: "Insider trades and rating changes for your symbols",
    schema: z.object({
      kinds: z.enum(["all", "insiders", "analysts"]).default("all").describe("Show"),
    }),
    defaultSize: { w: 4, h: 6 },
    minSize: { w: 3, h: 4 },
    Component: FeedWidget,
  }),
  positions: def({
    title: "Positions & orders",
    description: "What you hold and what's working",
    schema: z.object({
      tab: z.enum(["positions", "orders"]).default("positions").describe("Show"),
    }),
    defaultSize: { w: 8, h: 6 },
    minSize: { w: 4, h: 4 },
    Component: PositionsWidget,
  }),
  pulse: def({
    title: "Market pulse",
    description: "Indices, rates, commodities and crypto via ETFs",
    schema: z.object({
      symbols: symbols(["SPY", "QQQ", "DIA", "IWM", "TLT", "GLD", "USO", "IBIT"]),
    }),
    defaultSize: { w: 4, h: 7 },
    minSize: { w: 3, h: 4 },
    Component: PulseWidget,
  }),
  news: def({
    title: "News",
    description: "Headlines for your holdings, watchlists or the market",
    schema: z.object({
      scope: z
        .enum(["holdings", "watchlists", "market"])
        .default("watchlists")
        .describe("Headlines for"),
    }),
    defaultSize: { w: 4, h: 7 },
    minSize: { w: 3, h: 4 },
    Component: NewsWidget,
  }),
  alerts: def({
    title: "Active alerts",
    description: "Your alerts, closest to triggering first",
    schema: z.object({}),
    defaultSize: { w: 4, h: 5 },
    minSize: { w: 3, h: 3 },
    Component: AlertsWidget,
  }),
};

/** Saved settings, cleaned by the widget's schema (bad or old values fall back to defaults). */
export function widgetSettings(w: WidgetInstance): Record<string, unknown> {
  const schema = WIDGETS[w.type].schema;
  const parsed = schema.safeParse(w.settings ?? {});
  if (parsed.success) return parsed.data as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(schema.shape)) {
    const one = (schema.shape[key] as z.ZodType).safeParse(w.settings?.[key]);
    out[key] = one.success ? one.data : (schema.shape[key] as z.ZodType).parse(undefined);
  }
  return out;
}

// --- default dashboard ---------------------------------------------------------------------

const DEFAULT: [WidgetType, number, number, number, number][] = [
  // type, x, y, w, h (lg, 12 columns)
  ["performance", 0, 0, 8, 7],
  ["watchlist", 8, 0, 4, 9],
  ["positions", 0, 7, 8, 6],
  ["movers", 8, 9, 4, 7],
  ["pulse", 0, 13, 4, 7],
  ["events", 4, 13, 4, 7],
  ["alerts", 8, 16, 4, 5],
  ["news", 0, 20, 4, 7],
  ["feed", 4, 20, 4, 7],
  ["heatmap", 8, 21, 4, 6],
];

export function defaultDashboard(): Dashboard {
  const widgets = DEFAULT.map(([type], i) => ({ id: `w-${type}-${i}`, type, settings: {} }));
  const lg: LayoutItem[] = DEFAULT.map(([, x, y, w, h], i) => ({
    i: widgets[i]?.id as string,
    x,
    y,
    w,
    h,
  }));
  return { widgets, layouts: { lg } };
}

// --- settings form, generated from the schema ---------------------------------------------

type Field =
  | { key: string; label: string; kind: "enum"; options: string[] }
  | { key: string; label: string; kind: "symbols" }
  | { key: string; label: string; kind: "text" }
  | { key: string; label: string; kind: "number" }
  | { key: string; label: string; kind: "boolean" };

const humanize = (k: string) => k.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());

/** Fields the user edits in the settings popover. Hidden: nullable ids managed by the widget. */
export function settingsFields(schema: z.ZodObject): Field[] {
  const fields: Field[] = [];
  for (const [key, raw] of Object.entries(schema.shape)) {
    let s = raw as z.ZodType;
    const label = s.description ?? humanize(key);
    // unwrap .default() / .optional()
    while (s instanceof z.ZodDefault || s instanceof z.ZodOptional) {
      s = (s as z.ZodDefault<z.ZodType> | z.ZodOptional<z.ZodType>).unwrap() as z.ZodType;
    }
    if (s instanceof z.ZodNullable) continue;
    if (s instanceof z.ZodEnum) {
      fields.push({ key, label, kind: "enum", options: s.options.map(String) });
    } else if (s instanceof z.ZodArray) {
      fields.push({ key, label, kind: "symbols" });
    } else if (s instanceof z.ZodNumber) {
      fields.push({ key, label, kind: "number" });
    } else if (s instanceof z.ZodBoolean) {
      fields.push({ key, label, kind: "boolean" });
    } else if (s instanceof z.ZodString) {
      fields.push({ key, label, kind: "text" });
    }
  }
  return fields;
}
