import {
  type Asset,
  addDays,
  type Bar,
  type BarsQuery,
  type BarsResponse,
  type MarketStatus,
  type Movers,
  type NewsItem,
  nyParts,
  nyTime,
  rankSymbols,
  resolveRange,
  type SearchResult,
  type Snapshot,
  type Timeframe,
  timeframeForSpan,
} from "@trading/shared";
import { TtlCache } from "./cache.js";
import type { MarketDataProvider } from "./provider.js";

const MIN = 60_000;
const HOUR = 60 * MIN;

/** Most-searched tickers first; earlier entries get a bigger boost, so "A" suggests AAPL before AMD. */
const POPULAR =
  "AAPL NVDA MSFT TSLA AMZN GOOGL META SPY QQQ AMD AVGO NFLX PLTR COST INTC BRK.B JPM V MA WMT XOM JNJ KO DIS BA UNH HD PG LLY ORCL CRM ADBE PEP IWM DIA GOOG".split(
    " ",
  );
const POPULAR_RANK = new Map(POPULAR.map((s, i) => [s, i]));
const popularity = (a: Asset) => {
  const rank = POPULAR_RANK.get(a.symbol);
  // Large enough that "app" puts Apple (name match, 300) above obscure ticker prefixes (≤599),
  // but an exact ticker match (1000) still wins.
  return rank == null ? 0 : 400 - rank * 5;
};

const barsTtl = (tf: Timeframe) =>
  tf === "1Day" || tf === "1Week" ? 10 * MIN : tf === "1Hour" ? 2 * MIN : 30_000;

/** Caching, ranges and search on top of a MarketDataProvider. */
export class MarketService {
  private readonly cache = new TtlCache();

  constructor(
    readonly provider: MarketDataProvider,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  get source() {
    return this.provider.source;
  }

  async assets(): Promise<Map<string, Asset>> {
    return this.cache.getOrLoad("assets", 12 * HOUR, async () => {
      const list = await this.provider.assets();
      return new Map(list.map((a) => [a.symbol, a]));
    });
  }

  async asset(symbol: string): Promise<Asset | null> {
    return (await this.assets()).get(symbol) ?? null;
  }

  async status(): Promise<MarketStatus> {
    // Keyed by the (injectable) clock as well as expiring, so simulated time never reads stale state.
    const bucket = Math.floor(this.clock().getTime() / 30_000);
    return this.cache.getOrLoad(`status:${bucket}`, 30_000, () =>
      this.provider.marketStatus(this.clock()),
    );
  }

  async snapshots(symbols: string[]): Promise<Record<string, Snapshot>> {
    const unique = [...new Set(symbols)].sort();
    if (unique.length === 0) return {};
    // Cache per symbol so overlapping requests (search, watchlists, header) share results.
    const out: Record<string, Snapshot> = {};
    const missing: string[] = [];
    const bucket = Math.floor(this.clock().getTime() / 5_000);
    for (const s of unique) {
      const hit = this.peek<Snapshot | null>(`snap:${s}:${bucket}`);
      if (hit === undefined) missing.push(s);
      else if (hit) out[s] = hit;
    }
    if (missing.length) {
      const fresh = await this.provider.snapshots(missing);
      for (const s of missing) {
        const snap = fresh[s] ?? null;
        this.remember(`snap:${s}:${bucket}`, snap, 5_000);
        if (snap) out[s] = snap;
      }
    }
    return out;
  }

  async bars(symbol: string, query: BarsQuery): Promise<BarsResponse> {
    let start: Date;
    let end: Date;
    let timeframe: Timeframe;
    let lastSessionOnly = false;

    if (query.range === "custom" && query.from && query.to) {
      start = nyTime(query.from);
      end = new Date(Math.min(nyTime(addDays(query.to, 1)).getTime(), this.clock().getTime()));
      timeframe = timeframeForSpan(end.getTime() - start.getTime());
    } else {
      const r = resolveRange(query.range === "custom" ? "1M" : query.range, this.clock());
      ({ start, end, timeframe, lastSessionOnly } = r);
    }

    // Round the window so repeated requests within a minute hit the cache.
    const endKey = Math.floor(end.getTime() / MIN);
    const key = `bars:${symbol}:${timeframe}:${start.toISOString().slice(0, 13)}:${endKey}`;
    let bars = await this.cache.getOrLoad(key, barsTtl(timeframe), () =>
      this.provider.bars(symbol, timeframe, start, end),
    );

    if (lastSessionOnly && bars.length) bars = lastSession(bars);
    return { symbol, range: query.range, timeframe, source: this.source, bars };
  }

  async movers(): Promise<Movers> {
    const m = await this.cache.getOrLoad("movers", 2 * MIN, () => this.provider.movers(50));
    // The raw lists are dominated by warrants and sub-dollar stocks: keep listed names ≥ $2.
    const assets = await this.assets();
    // Five-letter Nasdaq symbols ending in W, U or R are warrants, units and rights.
    const derivative = (s: string) => s.length === 5 && /[WUR]$/.test(s);
    const keep = (r: { symbol: string; price: number }) =>
      r.price >= 2 && assets.has(r.symbol) && !derivative(r.symbol);
    return {
      gainers: m.gainers.filter(keep).slice(0, 10),
      losers: m.losers.filter(keep).slice(0, 10),
      mostActive: m.mostActive.filter((r) => assets.has(r.symbol)).slice(0, 10),
      updatedAt: m.updatedAt,
      source: this.source,
    };
  }

  async news(symbols: string[], limit = 20): Promise<NewsItem[]> {
    const key = `news:${[...symbols].sort().join(",")}:${limit}`;
    return this.cache.getOrLoad(key, 5 * MIN, () => this.provider.news(symbols, limit));
  }

  /** Last-session closes per symbol, thinned to at most `points` values. */
  async sparklines(symbols: string[], points = 40): Promise<Record<string, number[]>> {
    const out: Record<string, number[]> = {};
    await Promise.all(
      symbols.map(async (s) => {
        try {
          const { bars } = await this.bars(s, { range: "1D" } as BarsQuery);
          const step = Math.max(1, Math.ceil(bars.length / points));
          const closes = bars.filter((_, i) => i % step === 0 || i === bars.length - 1);
          out[s] = closes.map((b) => b.c);
        } catch {
          // one bad symbol shouldn't sink the rest
        }
      }),
    );
    return out;
  }

  async search(query: string, limit = 5): Promise<SearchResult[]> {
    const assets = [...(await this.assets()).values()];
    const matches = rankSymbols(query, assets, limit, popularity);
    let snaps: Record<string, Snapshot> = {};
    try {
      snaps = await this.snapshots(matches.map((m) => m.symbol));
    } catch {
      // Prices are a nice-to-have in search; names still help.
    }
    return matches.map((a) => ({
      symbol: a.symbol,
      name: a.name,
      exchange: a.exchange,
      price: snaps[a.symbol]?.price ?? null,
      changePct: snaps[a.symbol]?.changePct ?? null,
    }));
  }

  // Synchronous peek/remember around the TTL cache for per-symbol snapshot entries.
  private readonly small = new Map<string, { value: unknown; expires: number }>();
  private peek<T>(key: string): T | undefined {
    const hit = this.small.get(key);
    return hit && hit.expires > Date.now() ? (hit.value as T) : undefined;
  }
  private remember(key: string, value: unknown, ttlMs: number) {
    if (this.small.size > 5_000) this.small.clear();
    this.small.set(key, { value, expires: Date.now() + ttlMs });
  }
}

/** Keeps the bars of the most recent New York trading date. */
export function lastSession(bars: Bar[]): Bar[] {
  const last = bars.at(-1);
  if (!last) return bars;
  const date = nyParts(last.t * 1000).date;
  const from = nyTime(date).getTime() / 1000;
  return bars.filter((b) => b.t >= from);
}
