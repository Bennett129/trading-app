import {
  type Bar,
  isTradingDay,
  nyParts,
  type ScreenFilters,
  type ScreenResult,
  type ScreenRow,
  screenFiltersSchema,
  sessionHours,
} from "@trading/shared";
import { and, eq } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db/client.js";
import { savedScreens } from "../db/schema.js";
import { IntelUnavailable } from "../intel/client.js";
import type { IntelService } from "../intel/service.js";
import type { MarketService } from "../market/service.js";
import { notify } from "../notify/notifications.js";
import { heldSymbols, listWatchlists } from "../routes/dashboard.js";

/** About a hundred of the largest, most-traded US stocks; the default screening universe. */
export const SCREEN_UNIVERSE = (
  "AAPL MSFT NVDA AMZN GOOGL META AVGO TSLA BRK.B JPM LLY V UNH XOM MA JNJ PG HD COST ORCL " +
  "ABBV MRK CVX KO PEP BAC WMT NFLX CRM AMD ADBE TMO LIN MCD CSCO ACN ABT WFC DIS INTU QCOM " +
  "TXN DHR VZ AMGN CAT IBM PM GE NOW ISRG UBER AMAT SPGI GS NEE RTX HON PFE LOW UNP T BKNG " +
  "CMCSA AXP MS PLTR BLK SYK ELV LMT DE BA SBUX MDT ADP GILD VRTX PANW MU LRCX ADI MMC CB REGN " +
  "C SCHW TJX BMY MO SO DUK ZTS INTC CVS PYPL SHOP SNOW CRWD COIN MRVL ABNB"
).split(" ");

const MIN = 60_000;
const DAY = 86_400_000;
const TECH_TTL = 15 * MIN;
const COMPANY_TTL = 12 * 60 * MIN;

type Technicals = Omit<
  ScreenRow,
  "sector" | "marketCap" | "pe" | "netMargin" | "upside" | "insiderNet90d" | "nextEarnings"
>;
export interface Company {
  sector: string | null;
  marketCap: number | null;
  pe: number | null;
  netMargin: number | null;
  upside: number | null;
  insiderNet90d: number | null;
  nextEarnings: string | null;
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Wilder's RSI over the last `n` changes. */
export function rsi(closes: number[], n = 14): number | null {
  if (closes.length <= n) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= n; i++) {
    const d = (closes[i] as number) - (closes[i - 1] as number);
    if (d > 0) gain += d;
    else loss -= d;
  }
  gain /= n;
  loss /= n;
  for (let i = n + 1; i < closes.length; i++) {
    const d = (closes[i] as number) - (closes[i - 1] as number);
    gain = (gain * (n - 1) + Math.max(d, 0)) / n;
    loss = (loss * (n - 1) + Math.max(-d, 0)) / n;
  }
  if (loss === 0) return gain === 0 ? 50 : 100;
  return 100 - 100 / (1 + gain / loss);
}

/** Technical columns from daily bars (oldest first) and an optional live price. */
export function technicals(
  symbol: string,
  name: string,
  bars: Bar[],
  live?: { price: number; changePct: number | null },
): Technicals | null {
  const last = bars.at(-1);
  if (!last) return null;
  const closes = bars.map((b) => b.c);
  const price = live?.price ?? last.c;
  const back = (n: number) =>
    closes.length > n ? (closes[closes.length - 1 - n] as number) : null;
  const ret = (n: number) => {
    const b = back(n);
    return b ? price / b - 1 : null;
  };
  const sma = (n: number) => (closes.length >= n ? mean(closes.slice(-n)) : null);
  const sma200 = sma(200);
  const year = bars.slice(-252);
  const high = Math.max(...year.map((b) => b.h), price);
  const prev = back(1);
  return {
    symbol,
    name,
    price,
    changePct: live?.changePct ?? (prev ? last.c / prev - 1 : null),
    ret1M: ret(21),
    ret3M: ret(63),
    rsi14: rsi(closes.slice(-120)),
    sma50: sma(50),
    sma200,
    vsSma200: sma200 ? price / sma200 - 1 : null,
    fromHigh: high > 0 ? price / high - 1 : null,
    avgVolume: bars.length >= 20 ? mean(bars.slice(-20).map((b) => b.v)) : null,
    spark: closes.slice(-30),
  };
}

const EMPTY_COMPANY: Company = {
  sector: null,
  marketCap: null,
  pe: null,
  netMargin: null,
  upside: null,
  insiderNet90d: null,
  nextEarnings: null,
};

/** Returns true when the row passes every filter that's set. Missing data fails a set filter. */
export function matches(row: ScreenRow, f: ScreenFilters, today: string): boolean {
  const within = (v: number | null, min?: number | null, max?: number | null) =>
    (min == null || (v != null && v >= min)) && (max == null || (v != null && v <= max));
  if (f.text) {
    const t = f.text.trim().toUpperCase();
    if (t && !row.symbol.startsWith(t) && !row.name.toUpperCase().includes(t)) return false;
  }
  if (f.sectors?.length && (!row.sector || !f.sectors.includes(row.sector))) return false;
  if (f.earningsWithinDays != null) {
    if (!row.nextEarnings) return false;
    const days = (Date.parse(row.nextEarnings) - Date.parse(today)) / DAY;
    if (days < 0 || days > f.earningsWithinDays) return false;
  }
  return (
    within(row.price, f.priceMin, f.priceMax) &&
    within(row.changePct, f.changeMin, f.changeMax) &&
    within(row.ret3M, f.ret3MMin, f.ret3MMax) &&
    within(row.rsi14, f.rsiMin, f.rsiMax) &&
    within(row.vsSma200, f.vsSma200Min, f.vsSma200Max) &&
    within(row.fromHigh, f.fromHighMin, null) &&
    within(row.avgVolume, f.avgVolumeMin, null) &&
    within(row.marketCap, f.marketCapMin, f.marketCapMax) &&
    within(row.pe, f.peMin, f.peMax) &&
    within(row.netMargin, f.netMarginMin, null) &&
    within(row.upside, f.upsideMin, null) &&
    within(row.insiderNet90d, f.insiderNetMin, null)
  );
}

export class ScreenerService {
  private readonly tech = new Map<string, { value: Technicals | null; at: number }>();
  private readonly companies = new Map<string, { value: Company; at: number }>();
  private readonly queue = new Set<string>();
  private warming = false;
  private pausedUntil = 0;
  /** New York date whose saved-screen run is finished, so the evening doesn't keep re-checking. */
  private screensDoneFor = "";
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly db: Db,
    private readonly market: MarketService,
    private readonly intel: IntelService,
    private readonly clock: () => Date = () => new Date(),
    private readonly log?: FastifyBaseLogger,
  ) {}

  // --- technicals --------------------------------------------------------------------------

  private async technicalsFor(symbols: string[]): Promise<Map<string, Technicals>> {
    const now = Date.now();
    const stale = symbols.filter((s) => {
      const hit = this.tech.get(s);
      return !hit || now - hit.at > TECH_TTL;
    });
    if (stale.length) {
      const end = this.clock();
      const start = new Date(end.getTime() - 400 * DAY);
      const [bars, snaps, assets] = await Promise.all([
        this.market.provider.dailyBars(stale, start, end),
        this.market.snapshots(stale),
        this.market.assets(),
      ]);
      for (const s of stale) {
        const snap = snaps[s];
        this.tech.set(s, {
          value: technicals(
            s,
            assets.get(s)?.name ?? s,
            bars[s] ?? [],
            snap ? { price: snap.price, changePct: snap.changePct } : undefined,
          ),
          at: now,
        });
      }
    }
    const out = new Map<string, Technicals>();
    for (const s of symbols) {
      const v = this.tech.get(s)?.value;
      if (v) out.set(s, v);
    }
    return out;
  }

  // --- company data, fetched slowly in the background --------------------------------------

  companyStatus(symbols: string[]) {
    const ready = symbols.filter((s) => this.companies.has(s)).length;
    return { ready, total: symbols.length, enabled: this.intel.configured };
  }

  /** Fetches one symbol's company data from market-intel. Returns false if it should retry later. */
  async warm(symbol: string): Promise<boolean> {
    const now = this.clock();
    const ymd = (d: Date) => d.toISOString().slice(0, 10);
    const soft = <T>(p: Promise<T>) =>
      p.catch((err) => {
        if (err instanceof IntelUnavailable && err.reason === "unreachable") throw err;
        // one bad dataset (Yahoo off, ETF without filings, odd response) only blanks its columns
        if (!(err instanceof IntelUnavailable))
          this.log?.warn({ err, symbol }, "screener: dataset failed");
        return null;
      });
    try {
      const [overview, analysts, insiders, events] = await Promise.all([
        soft(this.intel.overview(symbol)),
        soft(this.intel.analysts(symbol)),
        soft(this.intel.insiders(symbol, 90, 25)),
        soft(
          this.intel.events(symbol, now, new Date(now.getTime() + 120 * DAY), {
            corporateOnly: true,
          }),
        ),
      ]);
      const window = insiders?.summary.find((s) => s.days === 90) ?? insiders?.summary[0];
      this.companies.set(symbol, {
        value: {
          sector: overview?.sector ?? null,
          marketCap: overview?.ratios.market_cap ?? null,
          pe: overview?.ratios.pe ?? null,
          netMargin: overview?.ratios.net_margin ?? null,
          upside: analysts?.targets?.upside ?? null,
          insiderNet90d: window ? window.netValue : null,
          nextEarnings:
            events?.events.find((e) => e.kind === "earnings" && e.date >= ymd(now))?.date ?? null,
        },
        at: Date.now(),
      });
      return true;
    } catch (err) {
      if (err instanceof IntelUnavailable && err.reason === "unreachable") return false;
      this.log?.warn({ err, symbol }, "screener: company data failed");
      this.companies.set(symbol, { value: EMPTY_COMPANY, at: Date.now() });
      return true;
    }
  }

  enqueue(symbols: string[]) {
    if (!this.intel.configured) return;
    const now = Date.now();
    for (const s of symbols) {
      const hit = this.companies.get(s);
      if (!hit || now - hit.at > COMPANY_TTL) this.queue.add(s);
    }
  }

  /** One step of the background warmer: at most one symbol at a time, gentle on SEC. */
  async warmNext(): Promise<void> {
    if (this.warming || Date.now() < this.pausedUntil) return;
    const next = this.queue.values().next().value;
    if (!next) return;
    this.warming = true;
    try {
      const ok = await this.warm(next);
      if (ok) this.queue.delete(next);
      else this.pausedUntil = Date.now() + 5 * MIN; // market-intel is down; try again later
    } finally {
      this.warming = false;
    }
  }

  start() {
    this.enqueue(SCREEN_UNIVERSE);
    this.timer = setInterval(() => {
      void this.warmNext().catch((err) => this.log?.warn({ err }, "screener warmer failed"));
      void this.runAlerts().catch((err) => this.log?.warn({ err }, "screen alerts failed"));
    }, 1_500);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // --- querying -------------------------------------------------------------------------

  private async universe(userId: string, which: ScreenFilters["universe"]): Promise<string[]> {
    const held = await heldSymbols(this.db, userId);
    const watched = (await listWatchlists(this.db, userId)).flatMap((l) => l.symbols);
    const raw =
      which === "holdings"
        ? held
        : which === "watchlists"
          ? watched
          : [...SCREEN_UNIVERSE, ...watched, ...held];
    const assets = await this.market.assets();
    return [...new Set(raw)].filter((s) => assets.has(s));
  }

  async query(userId: string, f: ScreenFilters): Promise<ScreenResult> {
    const symbols = await this.universe(userId, f.universe);
    this.enqueue(symbols);
    const tech = await this.technicalsFor(symbols);
    const today = nyParts(this.clock()).date;
    const rows: ScreenRow[] = [];
    for (const s of symbols) {
      const t = tech.get(s);
      if (!t) continue;
      rows.push({ ...t, ...(this.companies.get(s)?.value ?? EMPTY_COMPANY) });
    }
    const sectors = [...new Set(rows.map((r) => r.sector).filter((s): s is string => !!s))].sort();
    const hits = rows.filter((r) => matches(r, f, today));
    const key = f.sort;
    const sign = f.dir === "asc" ? 1 : -1;
    hits.sort((a, b) => {
      const x = a[key];
      const y = b[key];
      if (x == null && y == null) return a.symbol.localeCompare(b.symbol);
      if (x == null) return 1; // missing values last either way
      if (y == null) return -1;
      if (typeof x === "string" || typeof y === "string")
        return sign * String(x).localeCompare(String(y));
      return sign * ((x as number) - (y as number));
    });
    const status = this.companyStatus(symbols);
    const warnings: string[] = [];
    if (!status.enabled) {
      warnings.push(
        "Company filters (sector, valuation, analysts, insiders, earnings) need market-intel.",
      );
    } else if (status.ready < status.total) {
      warnings.push(
        `Company data is still loading in the background (${status.ready}/${status.total}); company filters skip symbols without it.`,
      );
    }
    return {
      rows: hits.slice(0, f.limit),
      total: hits.length,
      scanned: rows.length,
      sectors,
      companyData: status,
      warnings,
    };
  }

  // --- daily screen alerts -------------------------------------------------------------------

  private lastAlertCheck = 0;

  /** 30 minutes after the close on trading days, re-run alerting screens and notify about new matches. */
  async runAlerts(force = false): Promise<number> {
    const now = this.clock();
    if (!force && Date.now() - this.lastAlertCheck < 10 * MIN) return 0;
    this.lastAlertCheck = Date.now();
    const p = nyParts(now);
    const hours = isTradingDay(p.date) ? sessionHours(p.date) : null;
    const after =
      hours !== null && p.hour * 60 + p.minute >= hours.close.hour * 60 + hours.close.minute + 30;
    if (!force && (!after || this.screensDoneFor === p.date)) return 0;

    this.screensDoneFor = p.date;
    try {
      return await this.runSavedScreens(now, p.date);
    } catch (err) {
      this.screensDoneFor = ""; // try again in 10 minutes
      throw err;
    }
  }

  /** A saved screen was added or edited: let today's run look again. */
  screensChanged() {
    this.screensDoneFor = "";
  }

  private async runSavedScreens(now: Date, date: string): Promise<number> {
    const screens = await this.db.select().from(savedScreens).where(eq(savedScreens.alert, true));
    let sent = 0;
    for (const s of screens) {
      if (s.lastRunAt && nyParts(s.lastRunAt).date === date) continue;
      const parsed = screenFiltersSchema.safeParse(s.filters);
      if (!parsed.success) continue;
      const result = await this.query(s.userId, { ...parsed.data, limit: 200 });
      const now_ = result.rows.map((r) => r.symbol);
      const before = new Set(s.lastMatches ?? []);
      const fresh = now_.filter((x) => !before.has(x));
      if (s.lastMatches && fresh.length) {
        await notify(this.db, {
          userId: s.userId,
          kind: "alert",
          title: `Screen "${s.name}": ${fresh.length} new match${fresh.length === 1 ? "" : "es"}`,
          body:
            fresh.slice(0, 8).join(", ") + (fresh.length > 8 ? ` +${fresh.length - 8} more` : ""),
          link: "/search",
        });
        sent++;
      }
      await this.db
        .update(savedScreens)
        .set({ lastMatches: now_, lastRunAt: now })
        .where(and(eq(savedScreens.id, s.id), eq(savedScreens.userId, s.userId)));
    }
    return sent;
  }
}
