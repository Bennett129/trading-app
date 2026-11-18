import type { Asset, Bar, DataSource, MarketStatus, Snapshot, Timeframe } from "@trading/shared";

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
  /** Latest price data; unknown symbols are simply missing from the result. */
  snapshots(symbols: string[]): Promise<Record<string, Snapshot>>;
  marketStatus(now?: Date): Promise<MarketStatus>;
}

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
