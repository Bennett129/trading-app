import cors from "@fastify/cors";
import { approximateUsSession, type Health, type MarketStatus } from "@trading/shared";
import Fastify, { type FastifyInstance } from "fastify";
import { createAuth } from "./auth.js";
import type { Config } from "./config.js";
import type { Db } from "./db/client.js";
import { createMailer, type Mailer } from "./notify/email.js";
import { authRoutes } from "./routes/auth.js";
import { meRoutes } from "./routes/me.js";

const VERSION = "0.0.0";

export interface AppDeps {
  /** Without a database the API still serves /health and market routes; auth and /api/me are off. */
  db?: Db;
  mailer?: Mailer;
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
        alpaca: configured(config.ALPACA_KEY_ID, config.ALPACA_SECRET_KEY),
        marketIntel: configured(config.MARKET_INTEL_URL),
      },
    };
  });

  // Approximate session from the clock. Phase 2 replaces this with Alpaca's /clock.
  app.get(
    "/api/market/status",
    async (): Promise<MarketStatus> => ({
      session: approximateUsSession(),
      nextChange: null,
      live: false,
    }),
  );

  if (deps.db) {
    const auth = createAuth(config, deps.db, deps.mailer ?? createMailer(config, app.log));
    await app.register(authRoutes, { auth, origin: config.WEB_ORIGIN });
    await app.register(meRoutes, { auth, db: deps.db });
  } else {
    app.log.warn("DATABASE_URL not set: sign-in and /api/me are disabled");
  }

  return app;
}
