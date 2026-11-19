import { z } from "zod";

/**
 * Screener filters. Technical fields come from daily bars (always available); company fields
 * come from market-intel and are null until that symbol's data has been fetched.
 * Percentages are fractions (0.1 = 10%).
 */
const range = z.number().finite().nullable().optional();

export const SCREEN_UNIVERSES = ["all", "watchlists", "holdings"] as const;

export const SCREEN_SORT_KEYS = [
  "symbol",
  "price",
  "changePct",
  "ret1M",
  "ret3M",
  "rsi14",
  "vsSma200",
  "fromHigh",
  "avgVolume",
  "marketCap",
  "pe",
  "upside",
  "insiderNet90d",
  "nextEarnings",
] as const;
export type ScreenSortKey = (typeof SCREEN_SORT_KEYS)[number];

export const screenFiltersSchema = z.object({
  universe: z.enum(SCREEN_UNIVERSES).default("all"),
  /** Matches symbol or company name. */
  text: z.string().max(40).optional(),
  sectors: z.array(z.string().max(60)).max(20).optional(),
  priceMin: range,
  priceMax: range,
  changeMin: range,
  changeMax: range,
  ret3MMin: range,
  ret3MMax: range,
  rsiMin: range,
  rsiMax: range,
  vsSma200Min: range,
  vsSma200Max: range,
  /** Distance below the 52-week high: -0.05 = 5% under it. */
  fromHighMin: range,
  avgVolumeMin: range,
  marketCapMin: range,
  marketCapMax: range,
  peMin: range,
  peMax: range,
  netMarginMin: range,
  upsideMin: range,
  /** Net open-market insider $ over 90 days (positive = net buying). */
  insiderNetMin: range,
  earningsWithinDays: z.number().int().min(0).max(120).nullable().optional(),
  sort: z.enum(SCREEN_SORT_KEYS).default("changePct"),
  dir: z.enum(["asc", "desc"]).default("desc"),
  limit: z.number().int().min(1).max(200).default(100),
});
export type ScreenFilters = z.infer<typeof screenFiltersSchema>;
export type ScreenFiltersInput = z.input<typeof screenFiltersSchema>;

export const screenRowSchema = z.object({
  symbol: z.string(),
  name: z.string(),
  price: z.number(),
  changePct: z.number().nullable(),
  ret1M: z.number().nullable(),
  ret3M: z.number().nullable(),
  rsi14: z.number().nullable(),
  sma50: z.number().nullable(),
  sma200: z.number().nullable(),
  vsSma200: z.number().nullable(),
  fromHigh: z.number().nullable(),
  avgVolume: z.number().nullable(),
  /** Last ~30 daily closes for the sparkline. */
  spark: z.array(z.number()),
  // company data (null until fetched, or not applicable e.g. ETFs)
  sector: z.string().nullable(),
  marketCap: z.number().nullable(),
  pe: z.number().nullable(),
  netMargin: z.number().nullable(),
  upside: z.number().nullable(),
  insiderNet90d: z.number().nullable(),
  nextEarnings: z.string().nullable(),
});
export type ScreenRow = z.infer<typeof screenRowSchema>;

export const screenResultSchema = z.object({
  rows: z.array(screenRowSchema),
  /** Rows matching before `limit`. */
  total: z.number(),
  scanned: z.number(),
  sectors: z.array(z.string()),
  companyData: z.object({ ready: z.number(), total: z.number(), enabled: z.boolean() }),
  warnings: z.array(z.string()),
});
export type ScreenResult = z.infer<typeof screenResultSchema>;

export const savedScreenSchema = z.object({
  id: z.string(),
  name: z.string(),
  filters: screenFiltersSchema,
  /** Re-run daily after the close and notify about new matches. */
  alert: z.boolean(),
  createdAt: z.string(),
});
export type SavedScreen = z.infer<typeof savedScreenSchema>;

export const createScreenSchema = z.object({
  name: z.string().trim().min(1).max(60),
  filters: screenFiltersSchema,
  alert: z.boolean().default(false),
});
export const updateScreenSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  filters: screenFiltersSchema.optional(),
  alert: z.boolean().optional(),
});

/** Ready-made screens. */
export const SCREEN_PRESETS: {
  id: string;
  name: string;
  hint: string;
  filters: ScreenFiltersInput;
}[] = [
  {
    id: "oversold-quality",
    name: "Oversold quality",
    hint: "RSI under 35, profitable, still above the 200-day average",
    filters: { rsiMax: 35, netMarginMin: 0.1, vsSma200Min: 0, sort: "rsi14", dir: "asc" },
  },
  {
    id: "insider-buying",
    name: "Insider buying",
    hint: "Net open-market insider purchases over $100K in 90 days",
    filters: { insiderNetMin: 100_000, sort: "insiderNet90d", dir: "desc" },
  },
  {
    id: "analyst-upside",
    name: "Analyst upside",
    hint: "Mean price target 20%+ above the price",
    filters: { upsideMin: 0.2, sort: "upside", dir: "desc" },
  },
  {
    id: "uptrend-leaders",
    name: "Uptrend leaders",
    hint: "10%+ above the 200-day average and up 10%+ in 3 months",
    filters: { vsSma200Min: 0.1, ret3MMin: 0.1, sort: "ret3M", dir: "desc" },
  },
  {
    id: "near-highs",
    name: "Near 52-week highs",
    hint: "Within 3% of the 52-week high",
    filters: { fromHighMin: -0.03, sort: "fromHigh", dir: "desc" },
  },
  {
    id: "earnings-week",
    name: "Earnings this week",
    hint: "Reporting in the next 7 days",
    filters: { earningsWithinDays: 7, sort: "nextEarnings", dir: "asc" },
  },
];

// --- free-text query → filters ---------------------------------------------------------------

type NumKey = Extract<keyof ScreenFiltersInput, `${string}Min` | `${string}Max`>;

/** Field aliases for `key<value` / `key>value` tokens, and whether values are percentages. */
const FIELDS: Record<string, { min?: NumKey; max?: NumKey; pct?: boolean }> = {
  price: { min: "priceMin", max: "priceMax" },
  rsi: { min: "rsiMin", max: "rsiMax" },
  pe: { min: "peMin", max: "peMax" },
  cap: { min: "marketCapMin", max: "marketCapMax" },
  mcap: { min: "marketCapMin", max: "marketCapMax" },
  change: { min: "changeMin", max: "changeMax", pct: true },
  day: { min: "changeMin", max: "changeMax", pct: true },
  "3m": { min: "ret3MMin", max: "ret3MMax", pct: true },
  sma200: { min: "vsSma200Min", max: "vsSma200Max", pct: true },
  "200d": { min: "vsSma200Min", max: "vsSma200Max", pct: true },
  high: { min: "fromHighMin", pct: true },
  margin: { min: "netMarginMin", pct: true },
  upside: { min: "upsideMin", pct: true },
  insider: { min: "insiderNetMin" },
  vol: { min: "avgVolumeMin" },
  volume: { min: "avgVolumeMin" },
};

const SUFFIX: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };

function parseNumber(raw: string, pct: boolean): number | null {
  const m = raw
    .trim()
    .toLowerCase()
    .match(/^(-?\d+(?:\.\d+)?)([kmbt%]?)$/);
  if (!m) return null;
  const n = Number(m[1]);
  if (m[2] === "%") return n / 100;
  if (m[2]) return n * (SUFFIX[m[2]] as number);
  return pct ? n / 100 : n;
}

/**
 * Turns text like `rsi<30 pe<20 tech insider>100k earnings<7` into filters.
 * Unknown words become a name/symbol search; words that start a sector name select that sector.
 */
export function parseScreenText(
  text: string,
  sectors: string[],
): { filters: Partial<ScreenFiltersInput>; unknown: string[] } {
  const out: Partial<ScreenFiltersInput> = {};
  const unknown: string[] = [];
  const words: string[] = [];
  for (const token of text.split(/\s+/).filter(Boolean)) {
    const m = token.match(/^([a-z0-9]+)\s*(<=?|>=?)\s*(.+)$/i);
    if (m) {
      const key = (m[1] as string).toLowerCase();
      const op = (m[2] as string)[0];
      if (key === "earnings" && op === "<") {
        const n = Number(m[3]);
        if (Number.isFinite(n)) out.earningsWithinDays = Math.max(0, Math.min(120, Math.round(n)));
        continue;
      }
      const f = FIELDS[key];
      const value = f ? parseNumber(m[3] as string, Boolean(f.pct)) : null;
      const field = f && (op === ">" ? f.min : f.max);
      if (field && value != null) {
        (out as Record<string, number>)[field] = value;
        continue;
      }
      unknown.push(token);
      continue;
    }
    const sector = sectors.find(
      (s) => s.toLowerCase().startsWith(token.toLowerCase()) && token.length >= 3,
    );
    if (sector) out.sectors = [...new Set([...(out.sectors ?? []), sector])];
    else words.push(token);
  }
  if (words.length) out.text = words.join(" ");
  return { filters: out, unknown };
}
