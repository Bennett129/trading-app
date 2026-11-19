import cors from "@fastify/cors";
import type { Health } from "@trading/shared";
import Fastify, { type FastifyInstance } from "fastify";
import { createAuth } from "./auth.js";
import type { Config } from "./config.js";
import type { Db } from "./db/client.js";
import { AlertService, scheduleAlerts } from "./engine/alerts.js";
import { TradingEngine } from "./engine/trading.js";
import { IntelClient } from "./intel/client.js";
import { IntelService } from "./intel/service.js";
import { AlpacaProvider } from "./market/alpaca.js";
import { ProviderError } from "./market/provider.js";
import { SampleProvider } from "./market/sample.js";
import { MarketService } from "./market/service.js";
import { UserMarkets } from "./market/user-keys.js";
import { createMailer, type Mailer } from "./notify/email.js";
import { type PushSender, PushService } from "./notify/push.js";
import { alertRoutes } from "./routes/alerts.js";
import { authRoutes, requireUser } from "./routes/auth.js";
import { calendarRoutes } from "./routes/calendar.js";
import { dashboardRoutes } from "./routes/dashboard.js";
import { dataKeyRoutes } from "./routes/data-key.js";
import { marketRoutes } from "./routes/market.js";
import { meRoutes } from "./routes/me.js";
import { pushRoutes } from "./routes/push.js";
import { replayRoutes } from "./routes/replay.js";
import { screenerRoutes } from "./routes/screener.js";
import { stockRoutes } from "./routes/stocks.js";
import { tradingRoutes } from "./routes/trading.js";
import { ScreenerService } from "./screener/service.js";

const VERSION = "0.0.0";

export interface AppDeps {
  /** Without a database the API still serves /health and market routes; auth and /api/me are off. */
  db?: Db;
  mailer?: Mailer;
  market?: MarketService;
  /** Start the background order processor (off in tests, which call engine.tick() directly). */
  runEngine?: boolean;
  clock?: () => Date;
  /** Overrides the market-intel client (tests inject a fake fetch). */
  intel?: IntelClient | null;
  /** fetch used for users' own Alpaca keys (tests). */
  alpacaFetch?: typeof fetch;
  /** Replaces the real web-push sender (tests). */
  pushSender?: PushSender;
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

  let market = deps.market ?? createMarket(config);
  if (!deps.market && market.source === "alpaca") {
    // Fail loudly but keep the app usable: bad keys fall back to labelled sample data.
    try {
      await market.provider.marketStatus();
    } catch (err) {
      const upstream = err instanceof ProviderError ? err.upstreamStatus : undefined;
      if (upstream === 401 || upstream === 403) {
        app.log.error(
          "Alpaca rejected ALPACA_KEY_ID/ALPACA_SECRET_KEY (HTTP %d). Falling back to SAMPLE data. Regenerate the key pair and copy both values.",
          upstream,
        );
        market = new MarketService(new SampleProvider());
      } else {
        app.log.warn({ err }, "Alpaca check failed; continuing (may be a network blip)");
      }
    }
  }

  const intelClient =
    deps.intel !== undefined
      ? deps.intel
      : config.MARKET_INTEL_URL
        ? new IntelClient({ baseUrl: config.MARKET_INTEL_URL, apiKey: config.MARKET_INTEL_API_KEY })
        : null;
  const intel = new IntelService(intelClient, market, deps.clock);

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
        marketIntel: intel.configured ? "ok" : "unconfigured",
      },
    };
  });

  if (deps.db) {
    const auth = createAuth(config, deps.db, deps.mailer ?? createMailer(config, app.log));
    await app.register(authRoutes, { auth, origin: config.WEB_ORIGIN });
    await app.register(meRoutes, { auth, db: deps.db });
    const userMarkets = new UserMarkets(
      deps.db,
      market,
      config.DATA_KEY_SECRET,
      app.log,
      deps.alpacaFetch,
    );
    await app.register(marketRoutes, { market, requireUser: requireUser(auth), userMarkets });
    await app.register(dataKeyRoutes, { userMarkets, requireUser: requireUser(auth) });
    await app.register(stockRoutes, { intel, requireUser: requireUser(auth), clock: deps.clock });
    await app.register(dashboardRoutes, {
      db: deps.db,
      market,
      intel,
      requireUser: requireUser(auth),
      clock: deps.clock,
    });
    const engine = new TradingEngine(deps.db, market, deps.clock, app.log);
    app.decorate("engine", engine);
    await app.register(tradingRoutes, { engine, requireUser: requireUser(auth) });
    await app.register(calendarRoutes, {
      db: deps.db,
      engine,
      intel,
      requireUser: requireUser(auth),
      clock: deps.clock,
    });
    const mailer = deps.mailer ?? createMailer(config, app.log);
    const alerts = new AlertService(
      deps.db,
      market,
      mailer,
      config.WEB_ORIGIN,
      deps.clock,
      app.log,
    );
    app.decorate("alerts", alerts);
    await app.register(alertRoutes, {
      alerts,
      db: deps.db,
      requireUser: requireUser(auth),
      clock: deps.clock,
    });
    await app.register(replayRoutes, {
      db: deps.db,
      market,
      requireUser: requireUser(auth),
      clock: deps.clock,
    });
    const push = new PushService(
      deps.db,
      config.VAPID_PUBLIC_KEY && config.VAPID_PRIVATE_KEY && config.VAPID_SUBJECT
        ? {
            publicKey: config.VAPID_PUBLIC_KEY,
            privateKey: config.VAPID_PRIVATE_KEY,
            subject: config.VAPID_SUBJECT,
          }
        : null,
      app.log,
      deps.pushSender,
      deps.clock,
    );
    app.decorate("push", push);
    await app.register(pushRoutes, { push, requireUser: requireUser(auth) });
    const screener = new ScreenerService(deps.db, market, intel, deps.clock, app.log);
    app.decorate("screener", screener);
    await app.register(screenerRoutes, { db: deps.db, screener, requireUser: requireUser(auth) });
    if (deps.runEngine) {
      engine.start();
      screener.start();
      app.addHook("onClose", async () => screener.stop());
      push.start();
      app.addHook("onClose", async () => push.stop());
      const stopAlerts = scheduleAlerts(alerts, app.log);
      app.addHook("onClose", async () => stopAlerts());
      app.addHook("onClose", async () => engine.stop());
    }
  } else {
    if (config.NODE_ENV === "production") throw new Error("DATABASE_URL is required in production");
    app.log.warn("DATABASE_URL not set: sign-in is disabled and market routes are unauthenticated");
    await app.register(marketRoutes, { market });
    await app.register(stockRoutes, { intel, clock: deps.clock });
  }

  if (market.source === "sample") {
    app.log.warn(
      "Serving SAMPLE market data (synthetic prices); set valid ALPACA keys for real data",
    );
  }

  return app;
}

declare module "fastify" {
  interface FastifyInstance {
    /** Present when a database is configured. */
    engine?: TradingEngine;
    alerts?: AlertService;
    screener?: ScreenerService;
    push?: PushService;
  }
}
