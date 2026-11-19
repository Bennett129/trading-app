import {
  type Asset,
  addDays,
  approximateUsSession,
  type Bar,
  HISTORY_START,
  isTradingDay,
  type MarketStatus,
  type Movers,
  type NewsItem,
  nyParts,
  nyTime,
  type Snapshot,
  TIMEFRAME_MS,
  type Timeframe,
} from "@trading/shared";
import type { CorporateAction, MarketDataProvider } from "./provider.js";

/**
 * Deterministic synthetic prices for running without Alpaca keys (development, demos, tests).
 * Every response is labelled `source: "sample"` and the UI says so; nothing here is real data.
 *
 * Model: each symbol gets a seeded random walk of 5-minute bars over regular sessions
 * (NYSE trading days 09:30–16:00 ET; holidays are skipped, early closes are not shortened). Daily and weekly bars are aggregated from those,
 * so all ranges agree with each other.
 */

const UNIVERSE: [string, string, string][] = [
  ["AAPL", "Apple Inc.", "NASDAQ"],
  ["MSFT", "Microsoft Corporation", "NASDAQ"],
  ["NVDA", "NVIDIA Corporation", "NASDAQ"],
  ["AMZN", "Amazon.com, Inc.", "NASDAQ"],
  ["GOOGL", "Alphabet Inc. Class A", "NASDAQ"],
  ["META", "Meta Platforms, Inc.", "NASDAQ"],
  ["TSLA", "Tesla, Inc.", "NASDAQ"],
  ["AVGO", "Broadcom Inc.", "NASDAQ"],
  ["AMD", "Advanced Micro Devices, Inc.", "NASDAQ"],
  ["NFLX", "Netflix, Inc.", "NASDAQ"],
  ["COST", "Costco Wholesale Corporation", "NASDAQ"],
  ["INTC", "Intel Corporation", "NASDAQ"],
  ["PLTR", "Palantir Technologies Inc.", "NASDAQ"],
  ["QQQ", "Invesco QQQ Trust", "NASDAQ"],
  ["BRK.B", "Berkshire Hathaway Inc. Class B", "NYSE"],
  ["JPM", "JPMorgan Chase & Co.", "NYSE"],
  ["V", "Visa Inc.", "NYSE"],
  ["MA", "Mastercard Incorporated", "NYSE"],
  ["WMT", "Walmart Inc.", "NYSE"],
  ["XOM", "Exxon Mobil Corporation", "NYSE"],
  ["JNJ", "Johnson & Johnson", "NYSE"],
  ["KO", "The Coca-Cola Company", "NYSE"],
  ["DIS", "The Walt Disney Company", "NYSE"],
  ["BA", "The Boeing Company", "NYSE"],
  ["SPY", "SPDR S&P 500 ETF Trust", "ARCA"],
  ["IWM", "iShares Russell 2000 ETF", "ARCA"],
];

const BARS_PER_DAY = 78; // 6.5 h of 5-minute bars
const FIVE_MIN = 5 * 60;

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** mulberry32: small, fast, deterministic. */
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal via Box–Muller. */
const normal = (rand: () => number) =>
  Math.sqrt(-2 * Math.log(rand() || 1e-12)) * Math.cos(2 * Math.PI * rand());

const round = (n: number) => Math.round(n * 100) / 100;

interface Day {
  date: string;
  open: number;
  close: number;
}

class SymbolSeries {
  readonly days: Day[] = [];
  private readonly intraday = new Map<string, Bar[]>();

  constructor(
    private readonly symbol: string,
    until: string,
  ) {
    const seed = hash(symbol);
    const rand = rng(seed);
    const vol = 0.008 + (seed % 1000) / 1000 / 100; // 0.8%–1.8% daily
    const drift = 0.0004;
    let price = 20 + (seed % 380);
    for (let d = HISTORY_START; d <= until; d = addDays(d, 1)) {
      if (!isTradingDay(d)) continue;
      const open = price * (1 + normal(rand) * vol * 0.2);
      const close = open * Math.exp(drift - (vol * vol) / 2 + normal(rand) * vol);
      this.days.push({ date: d, open, close });
      price = close;
    }
  }

  /** The 78 five-minute bars of one session: a Brownian bridge from open to close. */
  sessionBars(day: Day): Bar[] {
    const cached = this.intraday.get(day.date);
    if (cached) return cached;
    const rand = rng(hash(`${this.symbol}|${day.date}`));
    const step = Math.abs(Math.log(day.close / day.open)) / 6 + 0.0015;
    const walk = [0];
    for (let i = 1; i <= BARS_PER_DAY; i++) walk.push((walk[i - 1] ?? 0) + normal(rand) * step);
    const last = walk[BARS_PER_DAY] ?? 0;
    const target = Math.log(day.close / day.open);
    const path = walk.map((w, i) => day.open * Math.exp(w + (target - last) * (i / BARS_PER_DAY)));

    const start = nyTime(day.date, 9, 30).getTime() / 1000;
    const bars: Bar[] = [];
    for (let i = 0; i < BARS_PER_DAY; i++) {
      const o = path[i] ?? day.open;
      const c = path[i + 1] ?? day.close;
      const wiggle = Math.abs(normal(rand)) * step * 0.4;
      bars.push({
        t: start + i * FIVE_MIN,
        o: round(o),
        h: round(Math.max(o, c) * (1 + wiggle)),
        l: round(Math.min(o, c) * (1 - wiggle)),
        c: round(c),
        v: Math.round(2_000 + rand() * 40_000 * (i === 0 || i === BARS_PER_DAY - 1 ? 4 : 1)),
      });
    }
    if (this.intraday.size > 400) this.intraday.clear();
    this.intraday.set(day.date, bars);
    return bars;
  }
}

function aggregate(bars: Bar[], bucketOf: (t: number) => number): Bar[] {
  const out: Bar[] = [];
  for (const b of bars) {
    const t = bucketOf(b.t);
    const cur = out[out.length - 1];
    if (cur && cur.t === t) {
      cur.h = Math.max(cur.h, b.h);
      cur.l = Math.min(cur.l, b.l);
      cur.c = b.c;
      cur.v += b.v;
    } else {
      out.push({ ...b, t });
    }
  }
  return out;
}

export class SampleProvider implements MarketDataProvider {
  readonly source = "sample" as const;
  private readonly series = new Map<string, SymbolSeries>();
  private readonly names = new Map(UNIVERSE.map(([s, n, e]) => [s, { name: n, exchange: e }]));

  constructor(private readonly clock: () => Date = () => new Date()) {}

  private get(symbol: string) {
    if (!this.names.has(symbol)) return null;
    const today = nyParts(this.clock()).date;
    let s = this.series.get(symbol);
    if (!s || s.days.at(-1)?.date !== today) {
      s = new SymbolSeries(symbol, today);
      this.series.set(symbol, s);
    }
    return s;
  }

  async assets(): Promise<Asset[]> {
    return UNIVERSE.map(([symbol, name, exchange]) => ({
      symbol,
      name,
      exchange,
      tradable: true,
      fractionable: true,
    }));
  }

  /** Bars visible at the current time: today's session is cut off at "now". */
  private fiveMinute(s: SymbolSeries, start: Date, end: Date): Bar[] {
    const now = this.clock().getTime() / 1000;
    const from = start.getTime() / 1000;
    const to = Math.min(end.getTime() / 1000, now);
    const out: Bar[] = [];
    for (const day of s.days) {
      const dayStart = nyTime(day.date, 9, 30).getTime() / 1000;
      if (dayStart + BARS_PER_DAY * FIVE_MIN <= from) continue;
      if (dayStart >= to) break;
      for (const b of s.sessionBars(day)) {
        if (b.t >= from && b.t < to) out.push(b);
      }
    }
    return out;
  }

  async bars(symbol: string, timeframe: Timeframe, start: Date, end: Date): Promise<Bar[]> {
    const s = this.get(symbol);
    if (!s) return [];
    if (timeframe === "1Day" || timeframe === "1Week") {
      const daily = this.daily(s, start, end);
      if (timeframe === "1Day") return daily;
      // Weekly bars start on the Monday of each week, like Alpaca's.
      return aggregate(daily, (t) => {
        const date = nyParts(t * 1000).date;
        const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
        return nyTime(addDays(date, -((dow + 6) % 7))).getTime() / 1000;
      });
    }
    const base = this.fiveMinute(s, start, end);
    const size = Math.max(TIMEFRAME_MS[timeframe] / 1000, FIVE_MIN);
    return size === FIVE_MIN ? base : aggregate(base, (t) => t - (t % size));
  }

  private daily(s: SymbolSeries, start: Date, end: Date): Bar[] {
    const now = this.clock();
    const today = nyParts(now).date;
    const out: Bar[] = [];
    for (const day of s.days) {
      const t = nyTime(day.date).getTime() / 1000;
      if (t * 1000 < start.getTime() || t * 1000 >= end.getTime()) continue;
      let bars = s.sessionBars(day);
      if (day.date === today) bars = bars.filter((b) => b.t * 1000 < now.getTime());
      if (bars.length === 0) continue;
      const [agg] = aggregate(bars, () => t);
      if (agg) out.push(agg);
    }
    return out;
  }

  async snapshots(symbols: string[]): Promise<Record<string, Snapshot>> {
    const now = this.clock();
    const out: Record<string, Snapshot> = {};
    for (const symbol of symbols) {
      const s = this.get(symbol);
      if (!s) continue;
      const daily = this.daily(s, new Date(now.getTime() - 10 * 86_400_000), now);
      const last = daily.at(-1);
      const prev = daily.at(-2);
      if (!last) continue;
      const price = last.c;
      const prevClose = prev?.c ?? null;
      out[symbol] = {
        symbol,
        price,
        prevClose,
        change: prevClose != null ? round(price - prevClose) : null,
        changePct: prevClose ? (price - prevClose) / prevClose : null,
        open: last.o,
        high: last.h,
        low: last.l,
        volume: last.v,
        bid: round(price - 0.01),
        ask: round(price + 0.01),
        updatedAt: now.toISOString(),
      };
    }
    return out;
  }

  async dailyBars(symbols: string[], start: Date, end: Date): Promise<Record<string, Bar[]>> {
    const out: Record<string, Bar[]> = {};
    for (const s of symbols) {
      const bars = await this.bars(s, "1Day", start, end);
      if (bars.length) out[s] = bars;
    }
    return out;
  }

  async movers(top: number): Promise<Omit<Movers, "source">> {
    const snaps = Object.values(await this.snapshots(UNIVERSE.map(([s]) => s)));
    const ranked = snaps
      .filter((s) => s.change != null && s.changePct != null)
      .map((s) => ({
        symbol: s.symbol,
        price: s.price,
        change: s.change as number,
        changePct: s.changePct as number,
      }))
      .sort((a, b) => b.changePct - a.changePct);
    return {
      gainers: ranked.filter((r) => r.changePct > 0).slice(0, top),
      losers: ranked
        .filter((r) => r.changePct < 0)
        .reverse()
        .slice(0, top),
      mostActive: snaps
        .sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0))
        .slice(0, top)
        .map((s) => ({ symbol: s.symbol, volume: s.volume ?? 0 })),
      updatedAt: this.clock().toISOString(),
    };
  }

  /** No sample headlines: synthetic news would be misleading. */
  async news(): Promise<NewsItem[]> {
    return [];
  }

  /** Sample data has no splits or dividends. */
  async corporateActions(): Promise<CorporateAction[]> {
    return [];
  }

  async marketStatus(now = this.clock()): Promise<MarketStatus> {
    return { session: approximateUsSession(now), nextChange: null, live: false };
  }
}
