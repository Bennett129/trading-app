import { z } from "zod";

/**
 * Company data from market-intel (SEC EDGAR + optional Yahoo), reshaped by the API for the stock
 * page. Every response carries `meta`: which sources answered and which parts are missing.
 * Percentages are fractions (0.058 = 5.8%), as in market-intel.
 */

const num = z.number().nullable().optional();

export const intelMetaSchema = z.object({
  sources: z.array(z.string()).default([]),
  stale: z.boolean().default(false),
  /** Human-readable notes about missing parts, e.g. "Analyst data needs Yahoo (switched off)". */
  warnings: z.array(z.string()).default([]),
});
export type IntelMeta = z.infer<typeof intelMetaSchema>;

export const KEY_STAT_KEYS = [
  "market_cap",
  "pe",
  "price_to_sales",
  "price_to_book",
  "fcf_yield",
  "gross_margin",
  "operating_margin",
  "net_margin",
  "return_on_equity",
  "debt_to_equity",
  "current_ratio",
] as const;

export const stockOverviewSchema = z.object({
  symbol: z.string(),
  name: z.string().nullable(),
  sector: z.string().nullable(),
  industry: z.string().nullable(),
  summary: z.string().nullable(),
  employees: z.number().nullable(),
  website: z.string().nullable(),
  fiscalYearEnd: z.string().nullable(),
  ratios: z.record(z.string(), z.number().nullable()),
  ttm: z.record(z.string(), z.number().nullable()),
  sharesOutstanding: z.number().nullable(),
  priceUsed: z.number().nullable(),
  meta: intelMetaSchema,
});
export type StockOverview = z.infer<typeof stockOverviewSchema>;

export const CHART_EVENT_KINDS = [
  "earnings",
  "dividend",
  "split",
  "analyst_up",
  "analyst_down",
  "analyst_other",
  "insider_buy",
  "insider_sell",
] as const;
export type ChartEventKind = (typeof CHART_EVENT_KINDS)[number];

export const chartEventSchema = z.object({
  /** YYYY-MM-DD (exchange date). */
  date: z.string(),
  kind: z.enum(CHART_EVENT_KINDS),
  title: z.string(),
  detail: z.string().nullable(),
  /** Earnings surprise (fraction), dividend amount, split ratio or insider $ value. */
  value: z.number().nullable(),
  upcoming: z.boolean(),
  url: z.string().nullable(),
});
export type ChartEvent = z.infer<typeof chartEventSchema>;

export const stockEventsSchema = z.object({
  symbol: z.string(),
  events: z.array(chartEventSchema),
  meta: intelMetaSchema,
});
export type StockEvents = z.infer<typeof stockEventsSchema>;

const anchorSchema = z.object({ t: z.string(), price: z.number() });

export const stockLevelsSchema = z.object({
  symbol: z.string(),
  levels: z.array(
    z.object({
      price: z.number(),
      kind: z.enum(["support", "resistance"]),
      strength: z.number(),
      touches: z.number(),
      first: z.string(),
      last: z.string(),
      broken: z.boolean(),
    }),
  ),
  channel: z
    .object({
      direction: z.enum(["up", "down", "flat"]),
      slopePerDay: z.number(),
      r2: z.number(),
      upper: z.array(anchorSchema),
      middle: z.array(anchorSchema),
      lower: z.array(anchorSchema),
    })
    .nullable(),
  atr: z.number().nullable(),
  barsUsed: z.number(),
  meta: intelMetaSchema,
});
export type StockLevels = z.infer<typeof stockLevelsSchema>;

export const stockAnalystsSchema = z.object({
  symbol: z.string(),
  targets: z
    .object({
      current: num,
      low: num,
      high: num,
      mean: num,
      median: num,
      upside: num,
    })
    .nullable(),
  recommendations: z.array(
    z.object({
      period: z.string(),
      strongBuy: z.number(),
      buy: z.number(),
      hold: z.number(),
      sell: z.number(),
      strongSell: z.number(),
      score: num,
    }),
  ),
  changes: z.array(
    z.object({
      date: z.string(),
      firm: z.string(),
      from: z.string().nullable(),
      to: z.string().nullable(),
      action: z.string().nullable(),
      target: num,
      priorTarget: num,
    }),
  ),
  netUpgrades90d: z.number(),
  meta: intelMetaSchema,
});
export type StockAnalysts = z.infer<typeof stockAnalystsSchema>;

export const insiderTradeSchema = z.object({
  date: z.string(),
  filed: z.string(),
  name: z.string(),
  roles: z.array(z.string()),
  code: z.string().nullable(),
  description: z.string().nullable(),
  side: z.enum(["buy", "sell", "other"]),
  shares: num,
  price: num,
  value: num,
  sharesAfter: num,
  plan: z.boolean(),
  url: z.string(),
});
export type InsiderTrade = z.infer<typeof insiderTradeSchema>;

export const stockInsidersSchema = z.object({
  symbol: z.string(),
  trades: z.array(insiderTradeSchema),
  summary: z.array(
    z.object({
      days: z.number(),
      buys: z.number(),
      sells: z.number(),
      buyValue: z.number(),
      sellValue: z.number(),
      netValue: z.number(),
      distinctBuyers: z.number(),
      distinctSellers: z.number(),
      plannedSellValue: z.number(),
    }),
  ),
  meta: intelMetaSchema,
});
export type StockInsiders = z.infer<typeof stockInsidersSchema>;

export const intelStatusSchema = z.object({
  configured: z.boolean(),
  reachable: z.boolean(),
  yahooEnabled: z.boolean().nullable(),
});
export type IntelStatus = z.infer<typeof intelStatusSchema>;

/** Error body when a dataset can't be served. `reason` drives the UI hint. */
export const intelErrorSchema = z.object({
  error: z.literal("intel_unavailable"),
  reason: z.enum(["unconfigured", "unreachable", "dataset_unavailable", "not_found", "upstream"]),
  message: z.string(),
});
export type IntelError = z.infer<typeof intelErrorSchema>;
