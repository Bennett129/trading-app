import type {
  Asset,
  Bar,
  DataSource,
  MarketStatus,
  Movers,
  NewsItem,
  Snapshot,
  Timeframe,
} from "@trading/shared";

/**
 * Everything the app needs from a market-data vendor. Alpaca is the real implementation; the
 * sample provider stands in when no keys are configured. Keeping this small makes a later switch
 * to a licensed vendor (or a user's own key) a matter of adding one class.
 */
export interface MarketDataProvider {
  readonly source: DataSource;
  /** Active, listed US equities and ETFs. */
  assets(): Promise<Asset[]>;
  /** Bars with `start <= t < end`, oldest first. */
  bars(symbol: string, timeframe: Timeframe, start: Date, end: Date): Promise<Bar[]>;
  /** Daily bars for many symbols at once (screener). Unknown symbols are missing. */
  dailyBars(symbols: string[], start: Date, end: Date): Promise<Record<string, Bar[]>>;
  /** Latest price data; unknown symbols are simply missing from the result. */
  snapshots(symbols: string[]): Promise<Record<string, Snapshot>>;
  marketStatus(now?: Date): Promise<MarketStatus>;
  /** Splits and cash dividends with an ex-date in [start, end] (YYYY-MM-DD). */
  corporateActions(symbols: string[], start: string, end: string): Promise<CorporateAction[]>;
  /** Today's top gainers, losers and most active by volume. */
  movers(top: number): Promise<Omit<Movers, "source">>;
  /** Latest headlines, newest first; all symbols when `symbols` is empty. */
  news(symbols: string[], limit: number): Promise<NewsItem[]>;
}

export type CorporateAction =
  | {
      id: string;
      kind: "split";
      symbol: string;
      exDate: string;
      /** Shares after / shares before: 10 for a 10-for-1 split, 0.1 for a 1-for-10 reverse split. */
      newRate: number;
      oldRate: number;
    }
  | {
      id: string;
      kind: "dividend";
      symbol: string;
      exDate: string;
      payableDate: string;
      /** Cash per share. */
      rate: number;
    };

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Upstream HTTP status, when the vendor answered. */
    readonly upstreamStatus?: number,
  ) {
    super(message);
  }
}
