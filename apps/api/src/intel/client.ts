import type { IntelError } from "@trading/shared";
import { TtlCache } from "../market/cache.js";

/**
 * HTTP client for the market-intel service (../market-intel). Responses are cached in-process;
 * failures are thrown as IntelUnavailable with a reason the UI can explain.
 */

export type IntelReason = IntelError["reason"];

export class IntelUnavailable extends Error {
  constructor(
    readonly reason: IntelReason,
    message: string,
  ) {
    super(message);
    this.name = "IntelUnavailable";
  }
}

export interface IntelClientOptions {
  baseUrl: string;
  apiKey?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export class IntelClient {
  private readonly cache = new TtlCache(1_000);
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;

  constructor(private readonly opts: IntelClientOptions) {
    this.fetchImpl = opts.fetch ?? fetch;
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
  }

  get<T>(path: string, ttlMs: number): Promise<T> {
    return this.cache.getOrLoad(`GET ${path}`, ttlMs, () => this.request<T>("GET", path));
  }

  post<T>(path: string, body: unknown, cacheKey: string, ttlMs: number): Promise<T> {
    return this.cache.getOrLoad(`POST ${path} ${cacheKey}`, ttlMs, () =>
      this.request<T>("POST", path, body),
    );
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          accept: "application/json",
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...(this.opts.apiKey ? { "x-api-key": this.opts.apiKey } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15_000),
      });
    } catch (err) {
      throw new IntelUnavailable(
        "unreachable",
        `market-intel is not reachable at ${this.baseUrl} (${(err as Error).name})`,
      );
    }
    if (res.ok) return (await res.json()) as T;

    const detail = (await res.json().catch(() => ({}))) as {
      error?: string;
      message?: string;
      detail?: { message?: string };
    };
    const message = detail.message ?? detail.detail?.message ?? `HTTP ${res.status}`;
    if (res.status === 404) throw new IntelUnavailable("not_found", message);
    if (res.status === 503 && detail.error === "dataset_unavailable") {
      throw new IntelUnavailable("dataset_unavailable", message);
    }
    if (res.status === 401) {
      throw new IntelUnavailable("upstream", "market-intel rejected MARKET_INTEL_API_KEY");
    }
    throw new IntelUnavailable("upstream", message);
  }
}
