import { EQUITY_RANGES } from "@trading/shared";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import { NotFoundError, OrderRejectedError, type TradingEngine } from "../engine/trading.js";
import { ProviderError } from "../market/provider.js";

const listQuery = z.object({
  status: z.enum(["open", "closed"]).optional(),
  symbol: z.string().max(12).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

export async function tradingRoutes(
  app: FastifyInstance,
  { engine, requireUser }: { engine: TradingEngine; requireUser: preHandlerHookHandler },
) {
  app.addHook("preHandler", requireUser);

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof OrderRejectedError) {
      return reply.code(422).send({ error: "order_rejected", message: err.message });
    }
    if (err instanceof NotFoundError) {
      return reply.code(404).send({ error: "not_found", message: err.message });
    }
    if (err instanceof z.ZodError) {
      // Malformed ids or query strings are the caller's mistake, not a server error.
      return reply.code(400).send({ error: "invalid_request", message: err.issues[0]?.message });
    }
    if (err instanceof ProviderError) {
      req.log.warn({ err }, "market data unavailable for trading");
      return reply.code(503).send({ error: "market_data_unavailable" });
    }
    return reply.send(err);
  });

  app.get("/api/me/portfolio", (req) => engine.portfolio(req.user.id));

  app.get("/api/me/equity", async (req) => {
    const { range } = z.object({ range: z.enum(EQUITY_RANGES).default("1M") }).parse(req.query);
    return engine.equity(req.user.id, range);
  });

  app.get("/api/me/orders", async (req) => {
    const q = listQuery.parse(req.query);
    return { orders: await engine.listOrders(req.user.id, q) };
  });

  app.get("/api/me/fills", async (req) => {
    const q = listQuery.omit({ status: true }).parse(req.query);
    return { fills: await engine.listFills(req.user.id, q) };
  });

  // Body validation happens in the engine so preview and submit report identical errors.
  app.post("/api/me/orders/preview", (req) => engine.preview(req.user.id, req.body as never));

  app.post("/api/me/orders", async (req, reply) => {
    const order = await engine.place(req.user.id, req.body as never);
    return reply.code(201).send(order);
  });

  app.patch("/api/me/orders/:id", async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    return engine.amend(req.user.id, id, req.body as never);
  });

  app.delete("/api/me/orders/:id", async (req) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    return engine.cancel(req.user.id, id);
  });
}
