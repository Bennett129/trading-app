import {
  createScreenSchema,
  type SavedScreen,
  screenFiltersSchema,
  updateScreenSchema,
} from "@trading/shared";
import { and, asc, eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { savedScreens } from "../db/schema.js";
import { ProviderError } from "../market/provider.js";
import type { ScreenerService } from "../screener/service.js";

const MAX_SCREENS = 20;

const toDto = (s: typeof savedScreens.$inferSelect): SavedScreen => ({
  id: s.id,
  name: s.name,
  filters: screenFiltersSchema.parse(s.filters ?? {}),
  alert: s.alert,
  createdAt: s.createdAt.toISOString(),
});

export async function screenerRoutes(
  app: FastifyInstance,
  {
    db,
    screener,
    requireUser,
  }: { db: Db; screener: ScreenerService; requireUser: preHandlerHookHandler },
) {
  app.addHook("preHandler", requireUser);
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ProviderError) {
      req.log.warn({ err }, "screener: market data unavailable");
      return reply.code(503).send({ error: "market_data_unavailable" });
    }
    return reply.send(err);
  });
  const bad = (reply: FastifyReply, issues: unknown) =>
    reply.code(400).send({ error: "invalid_request", issues });

  app.post("/api/screener/query", async (req, reply) => {
    const f = screenFiltersSchema.safeParse(req.body ?? {});
    if (!f.success) return bad(reply, f.error.issues);
    return screener.query(req.user.id, f.data);
  });

  app.get("/api/me/screens", async (req) => {
    const rows = await db
      .select()
      .from(savedScreens)
      .where(eq(savedScreens.userId, req.user.id))
      .orderBy(asc(savedScreens.createdAt));
    return { screens: rows.map(toDto) };
  });

  app.post("/api/me/screens", async (req, reply) => {
    const body = createScreenSchema.safeParse(req.body);
    if (!body.success) return bad(reply, body.error.issues);
    const count = await db
      .select({ id: savedScreens.id })
      .from(savedScreens)
      .where(eq(savedScreens.userId, req.user.id));
    if (count.length >= MAX_SCREENS) {
      return reply
        .code(422)
        .send({ error: "limit", message: `Up to ${MAX_SCREENS} saved screens` });
    }
    const [row] = await db
      .insert(savedScreens)
      .values({ userId: req.user.id, ...body.data })
      .returning();
    screener.screensChanged();
    return reply.code(201).send(toDto(row as typeof savedScreens.$inferSelect));
  });

  app.patch("/api/me/screens/:id", async (req, reply) => {
    const p = z.object({ id: z.uuid() }).safeParse(req.params);
    const body = updateScreenSchema.safeParse(req.body);
    if (!p.success || !body.success) return bad(reply, body.error?.issues);
    const patch: Partial<typeof savedScreens.$inferInsert> = { ...body.data };
    // New filters: the next daily run starts fresh instead of reporting everything as new.
    if (body.data.filters) patch.lastMatches = null;
    const [row] = await db
      .update(savedScreens)
      .set(patch)
      .where(and(eq(savedScreens.id, p.data.id), eq(savedScreens.userId, req.user.id)))
      .returning();
    if (!row) return reply.code(404).send({ error: "not_found" });
    screener.screensChanged();
    return toDto(row);
  });

  app.delete("/api/me/screens/:id", async (req, reply) => {
    const p = z.object({ id: z.uuid() }).safeParse(req.params);
    if (!p.success) return bad(reply, p.error.issues);
    const gone = await db
      .delete(savedScreens)
      .where(and(eq(savedScreens.id, p.data.id), eq(savedScreens.userId, req.user.id)))
      .returning({ id: savedScreens.id });
    if (gone.length === 0) return reply.code(404).send({ error: "not_found" });
    return reply.code(204).send();
  });
}
