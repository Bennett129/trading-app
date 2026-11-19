import {
  barsQuerySchema,
  type ChartEvent,
  type ChartEventKind,
  type InsiderTrade,
  type IntelMeta,
  type IntelStatus,
  type Snapshot,
  type StockAnalysts,
  type StockEvents,
  type StockInsiders,
  type StockLevels,
  type StockOverview,
} from "@trading/shared";
import type { MarketService } from "../market/service.js";
import { type IntelClient, IntelUnavailable } from "./client.js";

const MIN = 60_000;
const HOUR = 60 * MIN;

// --- market-intel response shapes (only the fields we read) -------------------------------

interface RawMeta {
  sources?: string[];
  stale?: boolean;
  warnings?: string[];
  yahoo_enabled?: boolean;
}
interface RawProfile {
  name: string;
  sector?: string | null;
  industry?: string | null;
  sic_description?: string | null;
  summary?: string | null;
  employees?: number | null;
  website?: string | null;
  fiscal_year_end?: string | null;
  meta?: RawMeta;
}
interface RawFundamentals {
  ttm: Record<string, number | null>;
  ratios: Record<string, number | null>;
  shares_outstanding?: number | null;
  price_used?: number | null;
  meta?: RawMeta;
}
interface RawEvent {
  date: string;
  type: string;
  title: string;
  confirmed?: boolean;
  url?: string | null;
  details?: Record<string, number | string | null>;
}
interface RawEvents {
  upcoming: RawEvent[];
  past: RawEvent[];
  meta?: RawMeta;
}
interface RawInsiderTx {
  filing_date: string;
  transaction_date: string | null;
  insider_name: string;
  roles: string[];
  code?: string | null;
  code_description?: string | null;
  acquired_disposed?: "A" | "D" | null;
  shares?: number | null;
  price?: number | null;
  value?: number | null;
  shares_owned_after?: number | null;
  is_derivative?: boolean;
  is_open_market?: boolean;
  is_10b5_1_plan?: boolean;
  url: string;
}
interface RawInsiders {
  transactions: RawInsiderTx[];
  summary: {
    days: number;
    buys: number;
    sells: number;
    buy_value: number;
    sell_value: number;
    net_value: number;
    distinct_buyers: number;
    distinct_sellers: number;
    planned_sell_value: number;
  }[];
  meta?: RawMeta;
}
interface RawAnalysts {
  price_targets?: {
    current_price?: number | null;
    low?: number | null;
    high?: number | null;
    mean?: number | null;
    median?: number | null;
    upside_to_mean?: number | null;
  } | null;
  recommendation_trend: {
    period: string;
    strong_buy: number;
    buy: number;
    hold: number;
    sell: number;
    strong_sell: number;
    score?: number | null;
  }[];
  rating_changes: {
    date: string;
    firm: string;
    to_grade?: string | null;
    from_grade?: string | null;
    action?: string | null;
    price_target?: number | null;
    prior_price_target?: number | null;
  }[];
  net_upgrades_90d: number;
  meta?: RawMeta;
}
interface RawAnchor {
  t: string;
  price: number;
}
interface RawLevels {
  levels: {
    price: number;
    kind: "support" | "resistance";
    strength: number;
    touches: number;
    first: string;
    last: string;
    broken: boolean;
  }[];
  channel: {
    direction: "up" | "down" | "flat";
    slope_per_day: number;
    r2: number;
    upper: RawAnchor[];
    middle: RawAnchor[];
    lower: RawAnchor[];
  } | null;
  atr: number | null;
  bars_used: number;
  meta?: RawMeta;
}
interface RawHealth {
  providers?: { yahoo_finance?: { enabled?: boolean } };
}

// --- helpers -------------------------------------------------------------------------------

const enc = encodeURIComponent;

function mergeMeta(parts: (RawMeta | undefined)[], extraWarnings: string[] = []): IntelMeta {
  const sources = new Set<string>();
  const warnings: string[] = [];
  let stale = false;
  for (const m of parts) {
    if (!m) continue;
    for (const s of m.sources ?? []) sources.add(s);
    stale ||= m.stale ?? false;
    for (const w of m.warnings ?? []) if (!warnings.includes(w)) warnings.push(w);
  }
  for (const w of extraWarnings) if (!warnings.includes(w)) warnings.push(w);
  return { sources: [...sources].sort(), stale, warnings };
}

/** Results of Promise.allSettled: values, plus a warning for each part that failed softly. */
function settle<T>(
  label: string,
  r: PromiseSettledResult<T>,
  warnings: string[],
  errors: IntelUnavailable[],
): T | null {
  if (r.status === "fulfilled") return r.value;
  const err = r.reason;
  if (!(err instanceof IntelUnavailable)) throw err;
  errors.push(err);
  warnings.push(
    err.reason === "dataset_unavailable"
      ? `${label}: needs Yahoo Finance, which is switched off in market-intel`
      : `${label}: ${err.message}`,
  );
  return null;
}

/** When every part failed for the same infrastructure reason, surface that instead of "empty". */
function rethrowIfAllFailed(errors: IntelUnavailable[], total: number) {
  if (errors.length < total) return;
  const hard = errors.find((e) => e.reason === "unreachable" || e.reason === "not_found");
  throw hard ?? errors[0];
}

const insiderSide = (t: RawInsiderTx): InsiderTrade["side"] =>
  t.code === "P" ? "buy" : t.code === "S" ? "sell" : "other";

const usdShort = (v: number) => {
  const a = Math.abs(v);
  if (a >= 1e9) return `$${(v / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (a >= 1e3) return `$${(v / 1e3).toFixed(0)}K`;
  return `$${v.toFixed(0)}`;
};

const pct = (f: number) => `${(f * 100).toFixed(1)}%`;

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Turns market-intel datasets into what the stock page needs. Without MARKET_INTEL_URL every
 * method throws IntelUnavailable("unconfigured"); the rest of the app keeps working.
 */
export class IntelService {
  constructor(
    private readonly client: IntelClient | null,
    private readonly market: MarketService,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  get configured() {
    return this.client !== null;
  }

  private c(): IntelClient {
    if (!this.client) {
      throw new IntelUnavailable(
        "unconfigured",
        "Company data needs the market-intel service: set MARKET_INTEL_URL in .env",
      );
    }
    return this.client;
  }

  async status(): Promise<IntelStatus> {
    if (!this.client) return { configured: false, reachable: false, yahooEnabled: null };
    try {
      const h = await this.client.get<RawHealth>("/health", 30_000);
      return {
        configured: true,
        reachable: true,
        yahooEnabled: h.providers?.yahoo_finance?.enabled ?? null,
      };
    } catch {
      return { configured: true, reachable: false, yahooEnabled: null };
    }
  }

  async overview(symbol: string): Promise<StockOverview> {
    const c = this.c();
    const snap = (
      await this.market.snapshots([symbol]).catch(() => ({}) as Record<string, Snapshot>)
    )[symbol];
    // Round the price so the fundamentals cache isn't busted by every tick.
    const price = snap?.price ? `?price=${snap.price.toPrecision(4)}` : "";
    const [p, f] = await Promise.allSettled([
      c.get<RawProfile>(`/v1/tickers/${enc(symbol)}/profile`, 6 * HOUR),
      c.get<RawFundamentals>(`/v1/tickers/${enc(symbol)}/fundamentals${price}`, HOUR),
    ]);
    const warnings: string[] = [];
    const errors: IntelUnavailable[] = [];
    const profile = settle("Profile", p, warnings, errors);
    const fund = settle("Fundamentals", f, warnings, errors);
    rethrowIfAllFailed(errors, 2);
    return {
      symbol,
      name: profile?.name ?? null,
      sector: profile?.sector ?? null,
      industry: profile?.industry ?? profile?.sic_description ?? null,
      summary: profile?.summary ?? null,
      employees: profile?.employees ?? null,
      website: profile?.website ?? null,
      fiscalYearEnd: profile?.fiscal_year_end ?? null,
      ratios: fund?.ratios ?? {},
      ttm: fund?.ttm ?? {},
      sharesOutstanding: fund?.shares_outstanding ?? null,
      priceUsed: fund?.price_used ?? null,
      meta: mergeMeta([profile?.meta, fund?.meta], warnings),
    };
  }

  /** `filings` caps how many Form 4 documents market-intel reads (each is one SEC request the first time). */
  async insiders(symbol: string, days = 365, filings = 120): Promise<StockInsiders> {
    const raw = await this.c().get<RawInsiders>(
      `/v1/tickers/${enc(symbol)}/insiders?limit=${filings}&days=${days}`,
      HOUR,
    );
    return {
      symbol,
      trades: raw.transactions
        .filter((t) => !t.is_derivative)
        .map((t) => ({
          date: t.transaction_date ?? t.filing_date,
          filed: t.filing_date,
          name: t.insider_name,
          roles: t.roles,
          code: t.code ?? null,
          description: t.code_description ?? null,
          side: insiderSide(t),
          shares: t.shares ?? null,
          price: t.price ?? null,
          value: t.value ?? null,
          sharesAfter: t.shares_owned_after ?? null,
          plan: t.is_10b5_1_plan ?? false,
          url: t.url,
        })),
      summary: raw.summary.map((s) => ({
        days: s.days,
        buys: s.buys,
        sells: s.sells,
        buyValue: s.buy_value,
        sellValue: s.sell_value,
        netValue: s.net_value,
        distinctBuyers: s.distinct_buyers,
        distinctSellers: s.distinct_sellers,
        plannedSellValue: s.planned_sell_value,
      })),
      meta: mergeMeta([raw.meta]),
    };
  }

  async analysts(symbol: string): Promise<StockAnalysts> {
    const raw = await this.c().get<RawAnalysts>(`/v1/tickers/${enc(symbol)}/analysts`, HOUR);
    const t = raw.price_targets;
    return {
      symbol,
      targets: t
        ? {
            current: t.current_price,
            low: t.low,
            high: t.high,
            mean: t.mean,
            median: t.median,
            upside: t.upside_to_mean,
          }
        : null,
      recommendations: raw.recommendation_trend.map((r) => ({
        period: r.period,
        strongBuy: r.strong_buy,
        buy: r.buy,
        hold: r.hold,
        sell: r.sell,
        strongSell: r.strong_sell,
        score: r.score,
      })),
      changes: raw.rating_changes.map((r) => ({
        date: r.date,
        firm: r.firm,
        from: r.from_grade ?? null,
        to: r.to_grade ?? null,
        action: r.action ?? null,
        target: r.price_target,
        priorTarget: r.prior_price_target,
      })),
      netUpgrades90d: raw.net_upgrades_90d,
      meta: mergeMeta([raw.meta]),
    };
  }

  /**
   * Earnings, dividends, splits, analyst actions and open-market insider trades between two
   * dates, flattened into chart markers. Each source is optional: a missing one becomes a warning.
   */
  async events(
    symbol: string,
    from: Date,
    to: Date,
    opts: { corporateOnly?: boolean } = {},
  ): Promise<StockEvents> {
    const c = this.c();
    const today = ymd(this.clock());
    const days = Math.min(
      1095,
      Math.max(30, Math.ceil((this.clock().getTime() - from.getTime()) / 86_400_000)),
    );
    const [ev, ins, an] = await Promise.allSettled([
      c.get<RawEvents>(`/v1/tickers/${enc(symbol)}/events?start=${ymd(from)}&end=${ymd(to)}`, HOUR),
      opts.corporateOnly ? Promise.resolve(null) : this.insiders(symbol, days, 60),
      opts.corporateOnly ? Promise.resolve(null) : this.analysts(symbol),
    ]);
    const warnings: string[] = [];
    const errors: IntelUnavailable[] = [];
    const rawEvents = settle("Earnings & dividends", ev, warnings, errors);
    const insiders = settle("Insider trades", ins, warnings, errors);
    const analysts = settle("Analyst actions", an, warnings, errors);
    rethrowIfAllFailed(errors, 3);

    const out: ChartEvent[] = [];
    const inRange = (d: string) => d >= ymd(from) && d <= ymd(to);
    const push = (e: Omit<ChartEvent, "upcoming">) => {
      if (inRange(e.date)) out.push({ ...e, upcoming: e.date > today });
    };

    const all = [...(rawEvents?.upcoming ?? []), ...(rawEvents?.past ?? [])];
    const earningsDays = all
      .filter((e) => e.type === "earnings")
      .map((e) => Date.parse(e.date) / 86_400_000);
    for (const e of all) {
      const d = e.details ?? {};
      if (e.type === "earnings") {
        const surprise = typeof d.surprise === "number" ? d.surprise : null;
        const actual = typeof d.eps_actual === "number" ? d.eps_actual : null;
        const est = typeof d.eps_estimate === "number" ? d.eps_estimate : null;
        push({
          date: e.date,
          kind: "earnings",
          title:
            surprise == null
              ? e.confirmed === false
                ? "Earnings (date not confirmed)"
                : "Earnings"
              : `Earnings ${surprise >= 0 ? "beat" : "miss"} (${surprise >= 0 ? "+" : ""}${pct(surprise)})`,
          detail:
            actual != null
              ? `EPS ${actual.toFixed(2)}${est != null ? ` vs est. ${est.toFixed(2)}` : ""}`
              : est != null
                ? `EPS est. ${est.toFixed(2)}`
                : null,
          value: surprise,
          url: e.url ?? null,
        });
      } else if (e.type === "earnings_release") {
        // EDGAR 8-K: only when Yahoo has no earnings entry within 3 days of it
        const day = Date.parse(e.date) / 86_400_000;
        if (earningsDays.some((x) => Math.abs(x - day) <= 3)) continue;
        push({
          date: e.date,
          kind: "earnings",
          title: "Earnings release",
          detail: "8-K filed with the SEC",
          value: null,
          url: e.url ?? null,
        });
      } else if (e.type === "ex_dividend") {
        const amount = typeof d.amount === "number" ? d.amount : null;
        push({
          date: e.date,
          kind: "dividend",
          title:
            amount != null
              ? `Dividend $${amount.toFixed(4).replace(/0{1,2}$/, "")}`
              : "Ex-dividend",
          detail: "Ex-dividend date",
          value: amount,
          url: e.url ?? null,
        });
      } else if (e.type === "split") {
        const ratio = typeof d.ratio === "number" ? d.ratio : null;
        push({
          date: e.date,
          kind: "split",
          title: e.title,
          detail: null,
          value: ratio,
          url: e.url ?? null,
        });
      }
    }

    // Open-market insider trades, one marker per day and side
    const byDay = new Map<string, { side: "buy" | "sell"; value: number; names: Set<string> }>();
    for (const t of insiders?.trades ?? []) {
      if (t.side === "other") continue;
      const key = `${t.date}|${t.side}`;
      const g = byDay.get(key) ?? { side: t.side, value: 0, names: new Set<string>() };
      g.value += t.value ?? 0;
      g.names.add(t.roles.length ? `${t.name} (${t.roles.join(", ")})` : t.name);
      byDay.set(key, g);
    }
    for (const [key, g] of byDay) {
      const date = key.slice(0, 10);
      push({
        date,
        kind: g.side === "buy" ? "insider_buy" : "insider_sell",
        title: `Insider ${g.side === "buy" ? "buying" : "selling"} ${usdShort(g.value)}`,
        detail:
          [...g.names].slice(0, 3).join("; ") + (g.names.size > 3 ? ` +${g.names.size - 3}` : ""),
        value: g.value,
        url: null,
      });
    }

    for (const r of analysts?.changes ?? []) {
      const kind: ChartEventKind =
        r.action === "up" ? "analyst_up" : r.action === "down" ? "analyst_down" : "analyst_other";
      const verb =
        r.action === "up"
          ? "upgrades"
          : r.action === "down"
            ? "downgrades"
            : r.action === "init"
              ? "starts at"
              : "keeps";
      const grade =
        r.action === "up" || r.action === "down"
          ? `${r.from ?? "?"} → ${r.to ?? "?"}`
          : (r.to ?? "");
      push({
        date: r.date.slice(0, 10),
        kind,
        title: `${r.firm} ${verb} ${grade}`.trim(),
        detail: r.target
          ? `Target $${r.target.toFixed(0)}${r.priorTarget ? ` (was $${r.priorTarget.toFixed(0)})` : ""}`
          : null,
        value: r.target ?? null,
        url: null,
      });
    }

    out.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind));
    return {
      symbol,
      events: out,
      meta: mergeMeta([rawEvents?.meta, insiders?.meta, analysts?.meta], warnings),
    };
  }

  /** Support/resistance and trend channel from one year of our own daily bars. */
  async levels(symbol: string): Promise<StockLevels> {
    const c = this.c();
    if (!(await this.market.asset(symbol))) {
      throw new IntelUnavailable("not_found", `Unknown symbol ${symbol}`);
    }
    const { bars } = await this.market.bars(symbol, barsQuerySchema.parse({ range: "1Y" }));
    if (bars.length < 20) {
      return {
        symbol,
        levels: [],
        channel: null,
        atr: null,
        barsUsed: bars.length,
        meta: { sources: [], stale: false, warnings: ["Not enough price history for levels"] },
      };
    }
    const last = bars[bars.length - 1];
    const raw = await c.post<RawLevels>(
      "/v1/technicals/levels",
      {
        symbol,
        bars: bars.map((b) => ({
          t: new Date(b.t * 1000).toISOString(),
          o: b.o,
          h: b.h,
          l: b.l,
          c: b.c,
          v: b.v,
        })),
        max_levels: 6,
      },
      `${symbol}:${bars.length}:${last?.t}:${last?.c}`,
      30 * MIN,
    );
    return {
      symbol,
      levels: raw.levels,
      channel: raw.channel
        ? {
            direction: raw.channel.direction,
            slopePerDay: raw.channel.slope_per_day,
            r2: raw.channel.r2,
            upper: raw.channel.upper,
            middle: raw.channel.middle,
            lower: raw.channel.lower,
          }
        : null,
      atr: raw.atr,
      barsUsed: raw.bars_used,
      meta: mergeMeta([raw.meta]),
    };
  }
}
