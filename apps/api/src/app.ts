import cors from "@fastify/cors";
import { approximateUsSession, type Health, type MarketStatus } from "@trading/shared";
import Fastify, { type FastifyInstance } from "fastify";
import type { Config } from "./config.js";

const VERSION = "0.0.0";

export async function buildApp(config: Config): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      config.NODE_ENV === "test"
        ? false
        : {
            level: config.LOG_LEVEL,
            transport: config.NODE_ENV === "development" ? { target: "pino-pretty" } : undefined,
          },
    genReqId: () => crypto.randomUUID(),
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
        postgres: configured(config.DATABASE_URL),
        redis: configured(config.REDIS_URL),
        alpaca: configured(config.ALPACA_KEY_ID, config.ALPACA_SECRET_KEY),
        marketIntel: configured(config.MARKET_INTEL_URL),
      },
    };
  });

  // Phase 0: approximate session from the clock. Phase 2 replaces this with Alpaca's /clock.
  app.get(
    "/market/status",
    async (): Promise<MarketStatus> => ({
      session: approximateUsSession(),
      nextChange: null,
      live: false,
    }),
  );

  return app;
}
