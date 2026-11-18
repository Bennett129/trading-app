import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import type { Db } from "../db/client.js";
import type { AlertService } from "../engine/alerts.js";
import { NotFoundError, OrderRejectedError } from "../engine/trading.js";
import { listNotifications, markRead } from "../notify/notifications.js";

export async function alertRoutes(
  app: FastifyInstance,
  {
    alerts,
    db,
    requireUser,
    clock = () => new Date(),
  }: { alerts: AlertService; db: Db; requireUser: preHandlerHookHandler; clock?: () => Date },
) {
  app.addHook("preHandler", requireUser);
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof OrderRejectedError) {
      return reply.code(422).send({ error: "invalid_alert", message: err.message });
    }
    if (err instanceof NotFoundError) return reply.code(404).send({ error: "not_found" });
    return reply.send(err);
  });

  const id = z.object({ id: z.uuid() });

  app.get("/api/me/alerts", async (req) => {
    const q = z
      .object({
        symbol: z.string().max(12).optional(),
        status: z.enum(["active", "all"]).optional(),
      })
      .parse(req.query);
    return { alerts: await alerts.list(req.user.id, q) };
  });
  app.post("/api/me/alerts", async (req, reply) =>
    reply.code(201).send(await alerts.create(req.user.id, req.body as never)),
  );
  app.patch("/api/me/alerts/:id", async (req) =>
    alerts.update(req.user.id, id.parse(req.params).id, req.body as never),
  );
  app.delete("/api/me/alerts/:id", async (req, reply) => {
    await alerts.remove(req.user.id, id.parse(req.params).id);
    return reply.code(204).send();
  });

  app.get("/api/me/notifications", async (req) => {
    const { limit } = z
      .object({ limit: z.coerce.number().int().min(1).max(100).default(30) })
      .parse(req.query);
    return listNotifications(db, req.user.id, limit);
  });
  app.post("/api/me/notifications/read", async (req) => {
    const body = z
      .object({ ids: z.union([z.literal("all"), z.array(z.uuid()).max(100)]) })
      .parse(req.body);
    await markRead(db, req.user.id, body.ids, clock());
    return listNotifications(db, req.user.id);
  });
}
