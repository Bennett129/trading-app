import {
  type BarsResponse,
  barsQuerySchema,
  normalizeSymbol,
  type SearchResult,
  type SnapshotsResponse,
  SYMBOL_RE,
} from "@trading/shared";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import { ProviderError } from "../market/provider.js";
import type { MarketService } from "../market/service.js";
import type { UserMarkets } from "../market/user-keys.js";

const MAX_SNAPSHOT_SYMBOLS = 50;

/**
 * Market data routes. Everything except /status needs a signed-in user: Alpaca's terms don't
 * allow serving its data to the public, only to this app's users.
 */
export async function marketRoutes(
  app: FastifyInstance,
  {
    market,
    requireUser,
    userMarkets,
  }: { market: MarketService; requireUser?: preHandlerHookHandler; userMarkets?: UserMarkets },
) {
  /** The user's own Alpaca key when they've connected one, otherwise the shared market. */
  const marketFor = (req: unknown) => {
    const user = (req as { user?: { id: string } }).user;
    return userMarkets && user ? userMarkets.forUser(user.id) : Promise.resolve(market);
  };
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ProviderError) {
      req.log.warn({ err }, "market data provider error");
      const status = err.status === 404 ? 404 : err.status === 429 ? 503 : 502;
      return reply.code(status).send({
        error: status === 404 ? "not_found" : "market_data_unavailable",
      });
    }
    return reply.send(err);
  });

  app.get("/api/market/status", () => market.status());

  app.register(async (authed) => {
    if (requireUser) authed.addHook("preHandler", requireUser);

    authed.get("/api/market/search", async (req): Promise<{ results: SearchResult[] }> => {
      const { q } = z.object({ q: z.string().max(40).default("") }).parse(req.query);
      return { results: q.trim() ? await market.search(q) : [] };
    });

    authed.get("/api/market/assets/:symbol", async (req, reply) => {
      const symbol = normalizeSymbol((req.params as { symbol: string }).symbol);
      const asset = SYMBOL_RE.test(symbol) ? await market.asset(symbol) : null;
      if (!asset) return reply.code(404).send({ error: "not_found" });
      return { ...asset, source: market.source };
    });

    authed.get(
      "/api/market/bars/:symbol",
      async (req, reply): Promise<BarsResponse | undefined> => {
        const symbol = normalizeSymbol((req.params as { symbol: string }).symbol);
        const query = barsQuerySchema.safeParse(req.query);
        if (!SYMBOL_RE.test(symbol) || !query.success) {
          reply.code(400).send({ error: "invalid_request", issues: query.error?.issues });
          return;
        }
        if (!(await market.asset(symbol))) {
          reply.code(404).send({ error: "not_found" });
          return;
        }
        return (await marketFor(req)).bars(symbol, query.data);
      },
    );

    authed.get(
      "/api/market/snapshots",
      async (req, reply): Promise<SnapshotsResponse | undefined> => {
        const { symbols } = z.object({ symbols: z.string().default("") }).parse(req.query);
        const list = symbols
          .split(",")
          .map(normalizeSymbol)
          .filter((s) => SYMBOL_RE.test(s));
        if (list.length > MAX_SNAPSHOT_SYMBOLS) {
          reply.code(400).send({ error: "too_many_symbols", max: MAX_SNAPSHOT_SYMBOLS });
          return;
        }
        const mk = await marketFor(req);
        return { source: mk.source, snapshots: await mk.snapshots(list) };
      },
    );

    const symbolList = (raw: unknown, max: number) =>
      String(raw ?? "")
        .split(",")
        .map(normalizeSymbol)
        .filter((s) => SYMBOL_RE.test(s))
        .slice(0, max);

    authed.get("/api/market/movers", async (req) => (await marketFor(req)).movers());

    authed.get("/api/market/news", async (req) => {
      const q = req.query as { symbols?: string; limit?: string };
      const limit = Math.min(50, Math.max(1, Number(q.limit) || 20));
      return { news: await (await marketFor(req)).news(symbolList(q.symbols, 30), limit) };
    });

    authed.get("/api/market/sparklines", async (req) => ({
      sparklines: await (await marketFor(req)).sparklines(
        symbolList((req.query as { symbols?: string }).symbols, MAX_SNAPSHOT_SYMBOLS),
      ),
    }));
  });
}
