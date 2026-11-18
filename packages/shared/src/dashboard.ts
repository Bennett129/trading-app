import { z } from "zod";
import { DATA_SOURCES, SYMBOL_RE } from "./bars";
import { chartEventSchema } from "./intel";

// --- Watchlists ----------------------------------------------------------------------------

export const MAX_WATCHLISTS = 10;
export const MAX_WATCHLIST_ITEMS = 50;

const symbolInput = z.string().trim().toUpperCase().regex(SYMBOL_RE, "Not a valid ticker");

export const watchlistSchema = z.object({
  id: z.string(),
  name: z.string(),
  symbols: z.array(z.string()),
});
export type Watchlist = z.infer<typeof watchlistSchema>;
export const watchlistsResponseSchema = z.object({ watchlists: z.array(watchlistSchema) });

export const watchlistNameSchema = z.object({ name: z.string().trim().min(1).max(40) });
export const watchlistItemSchema = z.object({ symbol: symbolInput });

// --- Dashboard -----------------------------------------------------------------------------

export const WIDGET_TYPES = [
  "watchlist",
  "shortcuts",
  "performance",
  "movers",
  "heatmap",
  "events",
  "feed",
  "positions",
  "pulse",
  "news",
  "alerts",
] as const;
export type WidgetType = (typeof WIDGET_TYPES)[number];

export const BREAKPOINTS = ["lg", "md", "sm"] as const;
export type Breakpoint = (typeof BREAKPOINTS)[number];
export const BREAKPOINT_WIDTHS: Record<Breakpoint, number> = { lg: 1200, md: 760, sm: 0 };
export const BREAKPOINT_COLS: Record<Breakpoint, number> = { lg: 12, md: 8, sm: 1 };

export const widgetInstanceSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  type: z.enum(WIDGET_TYPES),
  /** Validated by each widget's own schema in the web app; kept small here. */
  settings: z.record(z.string(), z.unknown()).default({}),
});
export type WidgetInstance = z.infer<typeof widgetInstanceSchema>;

export const layoutItemSchema = z.object({
  i: z.string(),
  x: z.number().int().min(0).max(100),
  y: z.number().int().min(0).max(10_000),
  w: z.number().int().min(1).max(12),
  h: z.number().int().min(1).max(40),
});
export type LayoutItem = z.infer<typeof layoutItemSchema>;

export const dashboardSchema = z.object({
  widgets: z.array(widgetInstanceSchema).max(30),
  layouts: z.partialRecord(z.enum(BREAKPOINTS), z.array(layoutItemSchema).max(30)),
});
export type Dashboard = z.infer<typeof dashboardSchema>;

// --- Market extras -------------------------------------------------------------------------

export const moverSchema = z.object({
  symbol: z.string(),
  price: z.number(),
  change: z.number(),
  changePct: z.number(),
});
export type Mover = z.infer<typeof moverSchema>;

export const moversSchema = z.object({
  gainers: z.array(moverSchema),
  losers: z.array(moverSchema),
  mostActive: z.array(z.object({ symbol: z.string(), volume: z.number() })),
  updatedAt: z.string().nullable(),
  source: z.enum(DATA_SOURCES),
});
export type Movers = z.infer<typeof moversSchema>;

export const newsItemSchema = z.object({
  id: z.string(),
  headline: z.string(),
  summary: z.string(),
  url: z.string(),
  source: z.string(),
  symbols: z.array(z.string()),
  createdAt: z.string(),
  image: z.string().nullable(),
});
export type NewsItem = z.infer<typeof newsItemSchema>;
export const newsResponseSchema = z.object({ news: z.array(newsItemSchema) });

export const sparklinesResponseSchema = z.object({
  /** Recent closes per symbol (last session), oldest first. */
  sparklines: z.record(z.string(), z.array(z.number())),
});

/** Events across the user's holdings and watchlists, each tagged with its symbol. */
export const eventsFeedSchema = z.object({
  events: z.array(chartEventSchema.extend({ symbol: z.string() })),
  symbols: z.array(z.string()),
  warnings: z.array(z.string()),
});
export type EventsFeed = z.infer<typeof eventsFeedSchema>;
export type FeedEvent = EventsFeed["events"][number];
