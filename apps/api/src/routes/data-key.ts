import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import { DataKeyError, type UserMarkets } from "../market/user-keys.js";

const bodySchema = z.object({
  keyId: z.string().trim().min(10).max(64).regex(/^\S+$/, "No spaces"),
  secretKey: z.string().trim().min(20).max(128).regex(/^\S+$/, "No spaces"),
  feed: z.enum(["iex", "sip"]).default("iex"),
});

/** Settings → Market data: connect, check and remove the user's own Alpaca key. */
export async function dataKeyRoutes(
  app: FastifyInstance,
  { userMarkets, requireUser }: { userMarkets: UserMarkets; requireUser: preHandlerHookHandler },
) {
  app.addHook("preHandler", requireUser);

  app.get("/api/me/data-key", (req) => userMarkets.status(req.user.id));

  app.put("/api/me/data-key", async (req, reply) => {
    const body = bodySchema.safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({
        error: "invalid_request",
        message: "Paste both the API key ID and the secret key from your Alpaca dashboard.",
      });
    }
    try {
      await userMarkets.save(req.user.id, body.data.keyId, body.data.secretKey, body.data.feed);
    } catch (err) {
      if (err instanceof DataKeyError) {
        return reply.code(422).send({ error: "data_key_rejected", message: err.message });
      }
      throw err;
    }
    return userMarkets.status(req.user.id);
  });

  app.delete("/api/me/data-key", async (req, reply) => {
    await userMarkets.remove(req.user.id);
    return reply.code(204).send();
  });
}
