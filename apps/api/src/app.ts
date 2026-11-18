import cors from "@fastify/cors";
import type { Health } from "@trading/shared";
import Fastify, { type FastifyInstance } from "fastify";
import { createAuth } from "./auth.js";
import type { Config } from "./config.js";
import type { Db } from "./db/client.js";
import { AlpacaProvider } from "./market/alpaca.js";
import { SampleProvider } from "./market/sample.js";
import { MarketService } from "./market/service.js";
import { createMailer, type Mailer } from "./notify/email.js";
import { authRoutes, requireUser } from "./routes/auth.js";
import { marketRoutes } from "./routes/market.js";
import { meRoutes } from "./routes/me.js";

const VERSION = "0.0.0";

export interface AppDeps {
  /** Without a database the API still serves /health and market routes; auth and /api/me are off. */
  db?: Db;
  mailer?: Mailer;
  market?: MarketService;
}

/** Alpaca when keys are configured, otherwise clearly labelled sample data. */
export function createMarket(config: Config): MarketService {
  const provider =
    config.ALPACA_KEY_ID && config.ALPACA_SECRET_KEY
      ? new AlpacaProvider({
          keyId: config.ALPACA_KEY_ID,
          secretKey: config.ALPACA_SECRET_KEY,
          feed: config.ALPACA_FEED,
        })
      : new SampleProvider();
  return new MarketService(provider);
}

/**
 * Routes are under /api so the web app can proxy `/api/*` here and keep everything same-origin
 * (first-party session cookies, no CORS in production). /health stays at the root for probes.
 */
export async function buildApp(config: Config, deps: AppDeps = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      config.NODE_ENV === "test"
        ? false
        : {
            level: config.LOG_LEVEL,
            transport: config.NODE_ENV === "development" ? { target: "pino-pretty" } : undefined,
          },
    genReqId: () => crypto.randomUUID(),
    trustProxy: true,
  });

  await app.register(cors, { origin: config.WEB_ORIGIN, credentials: true });

  const market = deps.market ?? createMarket(config);

  app.get("/health", async (): Promise<Health> => {
    const configured = (...values: (string | undefined)[]) =>
      values.every(Boolean) ? "ok" : "unconfigured";
    return {
      status: "ok",
      version: VERSION,
      uptimeSeconds: Math.round(process.uptime()),
      dependencies: {
        postgres: deps.db ? "ok" : "unconfigured",
        redis: configured(config.REDIS_URL),
        alpaca: market.source === "alpaca" ? "ok" : "unconfigured",
        marketIntel: configured(config.MARKET_INTEL_URL),
      },
    };
  });

  if (deps.db) {
    const auth = createAuth(config, deps.db, deps.mailer ?? createMailer(config, app.log));
    await app.register(authRoutes, { auth, origin: config.WEB_ORIGIN });
    await app.register(meRoutes, { auth, db: deps.db });
    await app.register(marketRoutes, { market, requireUser: requireUser(auth) });
  } else {
    if (config.NODE_ENV === "production") throw new Error("DATABASE_URL is required in production");
    app.log.warn("DATABASE_URL not set: sign-in is disabled and market routes are unauthenticated");
    await app.register(marketRoutes, { market });
  }

  if (market.source === "sample") {
    app.log.warn("ALPACA keys not set: serving SAMPLE market data (synthetic prices)");
  }

  return app;
}
