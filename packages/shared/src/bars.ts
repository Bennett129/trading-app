import { z } from "zod";

export const CHART_RANGES = ["1D", "1W", "1M", "6M", "1Y", "ALL"] as const;
export type ChartRange = (typeof CHART_RANGES)[number];

export const TIMEFRAMES = ["1Min", "5Min", "15Min", "30Min", "1Hour", "1Day", "1Week"] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];

export const TIMEFRAME_MS: Record<Timeframe, number> = {
  "1Min": 60_000,
  "5Min": 5 * 60_000,
  "15Min": 15 * 60_000,
  "30Min": 30 * 60_000,
  "1Hour": 60 * 60_000,
  "1Day": 24 * 60 * 60_000,
  "1Week": 7 * 24 * 60 * 60_000,
};

const DAY = 24 * 60 * 60_000;

/** Earliest date we ask for on "All" (Alpaca's IEX history starts in 2016). */
export const HISTORY_START = "2016-01-01";

export interface ResolvedRange {
  start: Date;
  end: Date;
  timeframe: Timeframe;
  /** 1D only: keep just the most recent session's bars (start reaches back over weekends). */
  lastSessionOnly: boolean;
}

/** Picks a bar size that gives roughly 100–1,500 points for an arbitrary span. */
export function timeframeForSpan(ms: number): Timeframe {
  if (ms <= 2 * DAY) return "5Min";
  if (ms <= 10 * DAY) return "30Min";
  if (ms <= 45 * DAY) return "1Hour";
  if (ms <= 4 * 365 * DAY) return "1Day";
  return "1Week";
}

export function resolveRange(range: ChartRange, now: Date = new Date()): ResolvedRange {
  const end = now;
  const back = (days: number) => new Date(now.getTime() - days * DAY);
  switch (range) {
    case "1D":
      // Reach back far enough to cover a weekend or holiday, then keep the latest session.
      return { start: back(5), end, timeframe: "5Min", lastSessionOnly: true };
    case "1W":
      return { start: back(7), end, timeframe: "30Min", lastSessionOnly: false };
    case "1M":
      return { start: back(31), end, timeframe: "1Hour", lastSessionOnly: false };
    case "6M":
      return { start: back(183), end, timeframe: "1Day", lastSessionOnly: false };
    case "1Y":
      return { start: back(366), end, timeframe: "1Day", lastSessionOnly: false };
    case "ALL":
      return {
        start: new Date(`${HISTORY_START}T00:00:00Z`),
        end,
        timeframe: "1Week",
        lastSessionOnly: false,
      };
  }
}

/** One OHLCV bar. `t` is the bar's start in Unix seconds (UTC). Prices are plain numbers: charts only. */
export const barSchema = z.object({
  t: z.number().int(),
  o: z.number(),
  h: z.number(),
  l: z.number(),
  c: z.number(),
  v: z.number(),
});
export type Bar = z.infer<typeof barSchema>;

export const DATA_SOURCES = ["alpaca", "sample"] as const;
export type DataSource = (typeof DATA_SOURCES)[number];

export const barsQuerySchema = z
  .object({
    range: z.enum([...CHART_RANGES, "custom"]).default("1M"),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  })
  .refine((q) => q.range !== "custom" || (q.from && q.to && q.from <= q.to), {
    message: "custom range needs from <= to (YYYY-MM-DD)",
  });
export type BarsQuery = z.infer<typeof barsQuerySchema>;

export const barsResponseSchema = z.object({
  symbol: z.string(),
  range: z.string(),
  timeframe: z.enum(TIMEFRAMES),
  source: z.enum(DATA_SOURCES),
  bars: z.array(barSchema),
});
export type BarsResponse = z.infer<typeof barsResponseSchema>;

export const assetSchema = z.object({
  symbol: z.string(),
  name: z.string(),
  exchange: z.string(),
  tradable: z.boolean(),
  fractionable: z.boolean(),
});
export type Asset = z.infer<typeof assetSchema>;

export const snapshotSchema = z.object({
  symbol: z.string(),
  price: z.number(),
  prevClose: z.number().nullable(),
  change: z.number().nullable(),
  changePct: z.number().nullable(),
  open: z.number().nullable(),
  high: z.number().nullable(),
  low: z.number().nullable(),
  volume: z.number().nullable(),
  bid: z.number().nullable(),
  ask: z.number().nullable(),
  /** ISO time of the latest trade. */
  updatedAt: z.string(),
});
export type Snapshot = z.infer<typeof snapshotSchema>;

export const snapshotsResponseSchema = z.object({
  source: z.enum(DATA_SOURCES),
  snapshots: z.record(z.string(), snapshotSchema),
});
export type SnapshotsResponse = z.infer<typeof snapshotsResponseSchema>;

export const searchResultSchema = z.object({
  symbol: z.string(),
  name: z.string(),
  exchange: z.string(),
  price: z.number().nullable(),
  changePct: z.number().nullable(),
});
export type SearchResult = z.infer<typeof searchResultSchema>;

/** Tickers are upper-case; Alpaca writes share classes with a dot (BRK.B). */
export const normalizeSymbol = (raw: string) => raw.trim().toUpperCase().replace(/[-/]/g, ".");
export const SYMBOL_RE = /^[A-Z][A-Z0-9.]{0,9}$/;
