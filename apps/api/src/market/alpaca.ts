import {
  type Asset,
  type Bar,
  type MarketSession,
  type MarketStatus,
  nyParts,
  nyTime,
  type Snapshot,
  type Timeframe,
} from "@trading/shared";
import { type MarketDataProvider, ProviderError } from "./provider.js";

const DATA_URL = "https://data.alpaca.markets";
/** Assets, clock and calendar come from the trading API; paper keys work for these reads. */
const TRADING_URL = "https://paper-api.alpaca.markets";

/** Exchanges we list. OTC is excluded: thin data and no fractional trading. */
const LISTED = new Set(["NASDAQ", "NYSE", "ARCA", "AMEX", "BATS"]);

interface AlpacaBar {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}
interface AlpacaSnapshot {
  latestTrade?: { t: string; p: number };
  latestQuote?: { ap: number; bp: number };
  dailyBar?: AlpacaBar;
  prevDailyBar?: AlpacaBar;
}
interface AlpacaAsset {
  symbol: string;
  name: string;
  exchange: string;
  status: string;
  tradable: boolean;
  fractionable: boolean;
}

export interface AlpacaOptions {
  keyId: string;
  secretKey: string;
  /** "iex" is the free feed; "sip" needs a paid plan. */
  feed?: "iex" | "sip";
  fetch?: typeof fetch;
}

export class AlpacaProvider implements MarketDataProvider {
  readonly source = "alpaca" as const;
  private readonly feed: "iex" | "sip";
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: AlpacaOptions) {
    this.feed = opts.feed ?? "iex";
    this.fetchImpl = opts.fetch ?? fetch;
  }

  private async get<T>(base: string, path: string, params: Record<string, string> = {}) {
    const url = new URL(path, base);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const res = await this.fetchImpl(url, {
      headers: {
        "APCA-API-KEY-ID": this.opts.keyId,
        "APCA-API-SECRET-KEY": this.opts.secretKey,
        accept: "application/json",
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      const status =
        res.status === 404 || res.status === 422 ? 404 : res.status === 429 ? 429 : 502;
      throw new ProviderError(
        `alpaca ${path} → ${res.status} ${body.slice(0, 200)}`,
        status,
        res.status,
      );
    }
    return (await res.json()) as T;
  }

  async assets(): Promise<Asset[]> {
    const rows = await this.get<AlpacaAsset[]>(TRADING_URL, "/v2/assets", {
      status: "active",
      asset_class: "us_equity",
    });
    return rows
      .filter((a) => a.status === "active" && LISTED.has(a.exchange))
      .map((a) => ({
        symbol: a.symbol,
        name: cleanName(a.name),
        exchange: a.exchange,
        tradable: a.tradable,
        fractionable: a.fractionable,
      }));
  }

  async bars(symbol: string, timeframe: Timeframe, start: Date, end: Date): Promise<Bar[]> {
    const out: Bar[] = [];
    let pageToken: string | undefined;
    // Pagination is bounded: 10 pages x 10k bars covers any range the UI asks for.
    for (let page = 0; page < 10; page++) {
      const res = await this.get<{ bars: AlpacaBar[] | null; next_page_token: string | null }>(
        DATA_URL,
        `/v2/stocks/${encodeURIComponent(symbol)}/bars`,
        {
          timeframe,
          start: start.toISOString(),
          end: end.toISOString(),
          limit: "10000",
          adjustment: "split",
          feed: this.feed,
          sort: "asc",
          ...(pageToken ? { page_token: pageToken } : {}),
        },
      );
      for (const b of res.bars ?? []) {
        out.push({ t: Math.floor(Date.parse(b.t) / 1000), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
      }
      if (!res.next_page_token) break;
      pageToken = res.next_page_token;
    }
    return out;
  }

  async snapshots(symbols: string[]): Promise<Record<string, Snapshot>> {
    if (symbols.length === 0) return {};
    const res = await this.get<Record<string, AlpacaSnapshot | null>>(
      DATA_URL,
      "/v2/stocks/snapshots",
      { symbols: symbols.join(","), feed: this.feed },
    );
    const out: Record<string, Snapshot> = {};
    for (const [symbol, s] of Object.entries(res)) {
      const price = s?.latestTrade?.p ?? s?.dailyBar?.c;
      if (!s || price == null) continue;
      const prevClose = s.prevDailyBar?.c ?? null;
      out[symbol] = {
        symbol,
        price,
        prevClose,
        change: prevClose != null ? price - prevClose : null,
        changePct: prevClose ? (price - prevClose) / prevClose : null,
        open: s.dailyBar?.o ?? null,
        high: s.dailyBar?.h ?? null,
        low: s.dailyBar?.l ?? null,
        volume: s.dailyBar?.v ?? null,
        bid: s.latestQuote?.bp || null,
        ask: s.latestQuote?.ap || null,
        updatedAt: s.latestTrade?.t ?? s.dailyBar?.t ?? new Date().toISOString(),
      };
    }
    return out;
  }

  async marketStatus(now = new Date()): Promise<MarketStatus> {
    const today = nyParts(now).date;
    const [clock, calendar] = await Promise.all([
      this.get<{ is_open: boolean; next_open: string; next_close: string }>(
        TRADING_URL,
        "/v2/clock",
      ),
      this.get<{ date: string; open: string; close: string }[]>(TRADING_URL, "/v2/calendar", {
        start: today,
        end: today,
      }),
    ]);
    const day = calendar.find((d) => d.date === today);
    let session: MarketSession = "closed";
    if (clock.is_open) session = "open";
    else if (day) {
      const [oh, om] = day.open.split(":").map(Number) as [number, number];
      const [ch, cm] = day.close.split(":").map(Number) as [number, number];
      const t = now.getTime();
      if (t >= nyTime(today, 4).getTime() && t < nyTime(today, oh, om).getTime()) session = "pre";
      else if (t >= nyTime(today, ch, cm).getTime() && t < nyTime(today, 20).getTime()) {
        session = "post";
      }
    }
    return {
      session,
      nextChange: clock.is_open ? clock.next_close : clock.next_open,
      live: true,
    };
  }
}

/** "Apple Inc. Common Stock" → "Apple Inc."; keeps share-class info like "Class A". */
export function cleanName(name: string): string {
  return name
    .replace(/\s+(Common Stock|Ordinary Shares|Common Shares|Shares of Beneficial Interest)$/i, "")
    .replace(/\s+(American Depositary Shares?|ADS)\b.*$/i, " ADR")
    .trim();
}
