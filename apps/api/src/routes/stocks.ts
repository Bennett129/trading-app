import { normalizeSymbol, SYMBOL_RE } from "@trading/shared";
import type { FastifyInstance, FastifyReply, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import { IntelUnavailable } from "../intel/client.js";
import type { IntelService } from "../intel/service.js";

const STATUS: Record<IntelUnavailable["reason"], number> = {
  unconfigured: 503,
  unreachable: 503,
  dataset_unavailable: 503,
  not_found: 404,
  upstream: 502,
};

const dateParam = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional();

/** Company data from market-intel for the stock page. Signed-in users only. */
export async function stockRoutes(
  app: FastifyInstance,
  {
    intel,
    requireUser,
    clock = () => new Date(),
  }: { intel: IntelService; requireUser?: preHandlerHookHandler; clock?: () => Date },
) {
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof IntelUnavailable) {
      if (err.reason !== "unconfigured") req.log.warn({ reason: err.reason }, err.message);
      return reply
        .code(STATUS[err.reason])
        .send({ error: "intel_unavailable", reason: err.reason, message: err.message });
    }
    return reply.send(err);
  });

  app.get("/api/intel/status", () => intel.status());

  app.register(async (authed) => {
    if (requireUser) authed.addHook("preHandler", requireUser);

    const symbolOf = (req: { params: unknown }, reply: FastifyReply) => {
      const symbol = normalizeSymbol((req.params as { symbol: string }).symbol);
      if (!SYMBOL_RE.test(symbol)) {
        reply.code(400).send({ error: "invalid_symbol" });
        return null;
      }
      return symbol;
    };

    authed.get("/api/stocks/:symbol/overview", async (req, reply) => {
      const s = symbolOf(req, reply);
      return s ? intel.overview(s) : undefined;
    });

    authed.get("/api/stocks/:symbol/insiders", async (req, reply) => {
      const s = symbolOf(req, reply);
      return s ? intel.insiders(s) : undefined;
    });

    authed.get("/api/stocks/:symbol/analysts", async (req, reply) => {
      const s = symbolOf(req, reply);
      return s ? intel.analysts(s) : undefined;
    });

    authed.get("/api/stocks/:symbol/levels", async (req, reply) => {
      const s = symbolOf(req, reply);
      return s ? intel.levels(s) : undefined;
    });

    authed.get("/api/stocks/:symbol/events", async (req, reply) => {
      const s = symbolOf(req, reply);
      if (!s) return;
      const q = z.object({ from: dateParam, to: dateParam }).safeParse(req.query);
      if (!q.success) return reply.code(400).send({ error: "invalid_request" });
      const now = clock();
      const from = q.data.from
        ? new Date(`${q.data.from}T00:00:00Z`)
        : new Date(now.getTime() - 365 * 86_400_000);
      const to = q.data.to
        ? new Date(`${q.data.to}T00:00:00Z`)
        : new Date(now.getTime() + 120 * 86_400_000);
      if (to < from || to.getTime() - from.getTime() > 6 * 366 * 86_400_000) {
        return reply.code(400).send({ error: "invalid_range" });
      }
      return intel.events(s, from, to);
    });
  });
}
