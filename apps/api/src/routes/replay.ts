import {
  addDays,
  type Bar,
  createReplaySchema,
  nyParts,
  nyTime,
  REPLAY_SPAN,
  type ReplayTimeframe,
  type ReplayView,
  replayOrderSchema,
} from "@trading/shared";
import { and, desc, eq } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { replaySessions } from "../db/schema.js";
import { ProviderError } from "../market/provider.js";
import type { MarketService } from "../market/service.js";
import {
  cancelOrder,
  equityAt,
  initialState,
  placeOrder,
  ReplayError,
  type ReplayState,
  step,
} from "../replay/sim.js";

const MAX_BARS = 4_000;
const MAX_SESSIONS = 20;

type Row = typeof replaySessions.$inferSelect;

function view(row: Row): ReplayView {
  const bars = row.bars as Bar[];
  const state = row.state as ReplayState;
  const startMs = nyTime(row.startDate).getTime() / 1000;
  const startIndex = Math.max(
    0,
    bars.findIndex((b) => b.t >= startMs),
  );
  return {
    id: row.id,
    symbol: row.symbol,
    timeframe: row.timeframe as ReplayTimeframe,
    start: row.startDate,
    bars: bars.slice(0, state.cursor + 1),
    totalBars: bars.length,
    startIndex,
    done: state.cursor >= bars.length - 1,
    startingCash: state.startingCash,
    cash: state.cash,
    position: state.position,
    equity: Math.round(equityAt(state, bars) * 100) / 100,
    orders: state.orders,
    fills: state.fills,
  };
}

export async function replayRoutes(
  app: FastifyInstance,
  {
    db,
    market,
    requireUser,
    clock = () => new Date(),
  }: { db: Db; market: MarketService; requireUser: preHandlerHookHandler; clock?: () => Date },
) {
  app.addHook("preHandler", requireUser);
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof ReplayError) {
      return reply.code(422).send({ error: "replay_rejected", message: err.message });
    }
    if (err instanceof ProviderError) {
      req.log.warn({ err }, "replay: market data unavailable");
      return reply.code(503).send({ error: "market_data_unavailable" });
    }
    return reply.send(err);
  });
  const bad = (reply: FastifyReply, issues: unknown) =>
    reply.code(400).send({ error: "invalid_request", issues });
  const idParam = z.object({ id: z.uuid() });

  /** Loads and locks the user's session, applies `fn` to its state and saves it. */
  async function mutate(
    userId: string,
    id: string,
    fn: (s: ReplayState, bars: Bar[]) => ReplayState,
  ) {
    return db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(replaySessions)
        .where(and(eq(replaySessions.id, id), eq(replaySessions.userId, userId)))
        .for("update");
      if (!row) return null;
      const state = fn(row.state as ReplayState, row.bars as Bar[]);
      const [saved] = await tx
        .update(replaySessions)
        .set({ state, updatedAt: new Date() })
        .where(eq(replaySessions.id, id))
        .returning();
      return saved ?? null;
    });
  }

  app.get("/api/replay/sessions", async (req) => {
    const rows = await db
      .select()
      .from(replaySessions)
      .where(eq(replaySessions.userId, req.user.id))
      .orderBy(desc(replaySessions.updatedAt))
      .limit(MAX_SESSIONS);
    return {
      sessions: rows.map((r) => {
        const bars = r.bars as Bar[];
        const s = r.state as ReplayState;
        return {
          id: r.id,
          symbol: r.symbol,
          timeframe: r.timeframe as ReplayTimeframe,
          start: r.startDate,
          progress: bars.length > 1 ? s.cursor / (bars.length - 1) : 1,
          equity: Math.round(equityAt(s, bars) * 100) / 100,
          startingCash: s.startingCash,
          updatedAt: r.updatedAt.toISOString(),
        };
      }),
    };
  });

  app.post("/api/replay/sessions", async (req, reply) => {
    const body = createReplaySchema.safeParse(req.body);
    if (!body.success) return bad(reply, body.error.issues);
    const { symbol, start, timeframe, startingCash } = body.data;
    const today = nyParts(clock()).date;
    const span = REPLAY_SPAN[timeframe];
    if (start >= addDays(today, -1)) {
      return reply
        .code(422)
        .send({ error: "replay_rejected", message: "Pick a start date in the past" });
    }
    if (!(await market.asset(symbol))) {
      return reply
        .code(422)
        .send({ error: "replay_rejected", message: `Unknown symbol ${symbol}` });
    }
    const ahead = addDays(start, span.aheadDays);
    const end = [ahead, today].sort()[0] as string; // earlier of the two YYYY-MM-DD dates
    let bars = await market.provider.bars(
      symbol,
      timeframe,
      nyTime(addDays(start, -span.behindDays)),
      nyTime(end),
    );
    if (bars.length > MAX_BARS) bars = bars.slice(bars.length - MAX_BARS);
    const startMs = nyTime(start).getTime() / 1000;
    const first = bars.findIndex((b) => b.t >= startMs);
    if (first < 1 || bars.length - first < 5) {
      return reply
        .code(422)
        .send({ error: "replay_rejected", message: "Not enough price history around that date" });
    }
    const existing = await db
      .select({ id: replaySessions.id })
      .from(replaySessions)
      .where(eq(replaySessions.userId, req.user.id));
    if (existing.length >= MAX_SESSIONS) {
      return reply.code(422).send({
        error: "limit",
        message: `Up to ${MAX_SESSIONS} replays; delete an old one first`,
      });
    }
    const [row] = await db
      .insert(replaySessions)
      .values({
        userId: req.user.id,
        symbol,
        timeframe,
        startDate: start,
        bars,
        state: initialState(first - 1, startingCash),
      })
      .returning();
    return reply.code(201).send(view(row as Row));
  });

  app.get("/api/replay/sessions/:id", async (req, reply) => {
    const p = idParam.safeParse(req.params);
    if (!p.success) return bad(reply, p.error.issues);
    const [row] = await db
      .select()
      .from(replaySessions)
      .where(and(eq(replaySessions.id, p.data.id), eq(replaySessions.userId, req.user.id)));
    if (!row) return reply.code(404).send({ error: "not_found" });
    return view(row);
  });

  app.post("/api/replay/sessions/:id/step", async (req, reply) => {
    const p = idParam.safeParse(req.params);
    const body = z
      .object({ bars: z.number().int().min(1).max(100).default(1) })
      .safeParse(req.body ?? {});
    if (!p.success || !body.success) return bad(reply, body.error?.issues);
    const row = await mutate(req.user.id, p.data.id, (s, bars) => step(s, bars, body.data.bars));
    if (!row) return reply.code(404).send({ error: "not_found" });
    return view(row);
  });

  app.post("/api/replay/sessions/:id/orders", async (req, reply) => {
    const p = idParam.safeParse(req.params);
    const body = replayOrderSchema.safeParse(req.body);
    if (!p.success || !body.success) return bad(reply, body.error?.issues);
    const row = await mutate(req.user.id, p.data.id, (s, bars) => {
      if (s.cursor >= bars.length - 1) throw new ReplayError("This replay has finished");
      return placeOrder(s, body.data);
    });
    if (!row) return reply.code(404).send({ error: "not_found" });
    return reply.code(201).send(view(row));
  });

  app.delete("/api/replay/sessions/:id/orders/:orderId", async (req, reply) => {
    const p = z.object({ id: z.uuid(), orderId: z.string().max(20) }).safeParse(req.params);
    if (!p.success) return bad(reply, p.error.issues);
    const row = await mutate(req.user.id, p.data.id, (s) => cancelOrder(s, p.data.orderId));
    if (!row) return reply.code(404).send({ error: "not_found" });
    return view(row);
  });

  app.delete("/api/replay/sessions/:id", async (req, reply) => {
    const p = idParam.safeParse(req.params);
    if (!p.success) return bad(reply, p.error.issues);
    const gone = await db
      .delete(replaySessions)
      .where(and(eq(replaySessions.id, p.data.id), eq(replaySessions.userId, req.user.id)))
      .returning({ id: replaySessions.id });
    if (gone.length === 0) return reply.code(404).send({ error: "not_found" });
    return reply.code(204).send();
  });
}
