import { pushSubscribeSchema } from "@trading/shared";
import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import type { PushService } from "../notify/push.js";

const endpointBody = z.object({ endpoint: z.string().max(2048) });

/** Settings → Notifications: turn web push on/off per device, list devices, send a test. */
export async function pushRoutes(
  app: FastifyInstance,
  { push, requireUser }: { push: PushService; requireUser: preHandlerHookHandler },
) {
  app.addHook("preHandler", requireUser);

  app.get("/api/push/config", () => ({ enabled: push.enabled, publicKey: push.publicKey }));

  app.get("/api/me/push/devices", async (req) => ({ devices: await push.devices(req.user.id) }));

  app.post("/api/me/push/devices", async (req, reply) => {
    if (!push.enabled) {
      return reply
        .code(409)
        .send({
          error: "push_disabled",
          message: "Push notifications aren't set up on this server.",
        });
    }
    const body = pushSubscribeSchema.safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({
        error: "invalid_request",
        message: body.error.issues[0]?.message ?? "Invalid push subscription",
      });
    }
    const id = await push.subscribe(req.user.id, body.data);
    return reply.code(201).send({ id });
  });

  /** Removes this browser's subscription (the page sends its own endpoint). */
  app.post("/api/me/push/devices/remove", async (req, reply) => {
    const body = endpointBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_request" });
    await push.removeByEndpoint(req.user.id, body.data.endpoint);
    return reply.code(204).send();
  });

  app.delete<{ Params: { id: string } }>("/api/me/push/devices/:id", async (req, reply) => {
    if (!z.uuid().safeParse(req.params.id).success) {
      return reply.code(404).send({ error: "not_found" });
    }
    await push.removeById(req.user.id, req.params.id);
    return reply.code(204).send();
  });

  app.post("/api/me/push/test", async (req) => ({ sent: await push.sendTest(req.user.id) }));
}
