import {
  type Dashboard,
  dashboardSchema,
  type EventsFeed,
  MAX_WATCHLIST_ITEMS,
  MAX_WATCHLISTS,
  normalizeSymbol,
  SYMBOL_RE,
  type Watchlist,
  watchlistItemSchema,
  watchlistNameSchema,
} from "@trading/shared";
import { and, asc, eq, gt, inArray, max, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { dashboards, positions, watchlistItems, watchlists } from "../db/schema.js";
import { getActiveAccount } from "../engine/accounts.js";
import { IntelUnavailable } from "../intel/client.js";
import type { IntelService } from "../intel/service.js";
import type { MarketService } from "../market/service.js";

const STARTER = ["AAPL", "MSFT", "NVDA", "AMZN", "SPY", "QQQ"];
const FEED_SYMBOLS = 15;

const bad = (reply: FastifyReply, issues: unknown) =>
  reply.code(400).send({ error: "invalid_request", issues });

export async function listWatchlists(db: Db, userId: string): Promise<Watchlist[]> {
  let lists = await db
    .select()
    .from(watchlists)
    .where(eq(watchlists.userId, userId))
    .orderBy(asc(watchlists.position), asc(watchlists.createdAt));
  if (lists.length === 0) {
    // First visit: a starter list so the dashboard isn't empty.
    const [created] = await db.insert(watchlists).values({ userId, name: "Watchlist" }).returning();
    if (created) {
      await db
        .insert(watchlistItems)
        .values(STARTER.map((symbol, position) => ({ watchlistId: created.id, symbol, position })))
        .onConflictDoNothing();
      lists = [created];
    }
  }
  const items = lists.length
    ? await db
        .select()
        .from(watchlistItems)
        .where(
          inArray(
            watchlistItems.watchlistId,
            lists.map((l) => l.id),
          ),
        )
        .orderBy(asc(watchlistItems.position), asc(watchlistItems.addedAt))
    : [];
  return lists.map((l) => ({
    id: l.id,
    name: l.name,
    symbols: items.filter((i) => i.watchlistId === l.id).map((i) => i.symbol),
  }));
}

export async function heldSymbols(db: Db, userId: string): Promise<string[]> {
  const account = await getActiveAccount(db, userId);
  if (!account) return [];
  const rows = await db
    .select({ symbol: positions.symbol })
    .from(positions)
    .where(and(eq(positions.accountId, account.id), gt(positions.qty, "0")));
  return rows.map((r) => r.symbol);
}

/** Limits concurrency so a cold cache doesn't flood market-intel (and SEC behind it). */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (t: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i] as T);
      }
    }),
  );
  return out;
}

export async function dashboardRoutes(
  app: FastifyInstance,
  {
    db,
    market,
    intel,
    requireUser,
    clock = () => new Date(),
  }: {
    db: Db;
    market: MarketService;
    intel: IntelService;
    requireUser: preHandlerHookHandler;
    clock?: () => Date;
  },
) {
  app.addHook("preHandler", requireUser);

  // --- watchlists ------------------------------------------------------------------------

  const ownList = async (userId: string, id: string) => {
    const [row] = await db
      .select()
      .from(watchlists)
      .where(and(eq(watchlists.id, id), eq(watchlists.userId, userId)));
    return row ?? null;
  };
  const idParam = z.object({ id: z.uuid() });

  app.get("/api/me/watchlists", async (req) => ({
    watchlists: await listWatchlists(db, req.user.id),
  }));

  app.post("/api/me/watchlists", async (req, reply) => {
    const body = watchlistNameSchema.safeParse(req.body);
    if (!body.success) return bad(reply, body.error.issues);
    const existing = await listWatchlists(db, req.user.id);
    if (existing.length >= MAX_WATCHLISTS) {
      return reply
        .code(422)
        .send({ error: "limit", message: `Up to ${MAX_WATCHLISTS} watchlists` });
    }
    const [row] = await db
      .insert(watchlists)
      .values({ userId: req.user.id, name: body.data.name, position: existing.length })
      .returning();
    return reply.code(201).send({ id: row?.id, name: row?.name, symbols: [] });
  });

  app.patch("/api/me/watchlists/:id", async (req, reply) => {
    const p = idParam.safeParse(req.params);
    const body = watchlistNameSchema.safeParse(req.body);
    if (!p.success || !body.success) return bad(reply, body.error?.issues);
    if (!(await ownList(req.user.id, p.data.id)))
      return reply.code(404).send({ error: "not_found" });
    await db.update(watchlists).set({ name: body.data.name }).where(eq(watchlists.id, p.data.id));
    return { ok: true };
  });

  app.delete("/api/me/watchlists/:id", async (req, reply) => {
    const p = idParam.safeParse(req.params);
    if (!p.success) return bad(reply, p.error.issues);
    if (!(await ownList(req.user.id, p.data.id)))
      return reply.code(404).send({ error: "not_found" });
    await db.delete(watchlists).where(eq(watchlists.id, p.data.id));
    return reply.code(204).send();
  });

  app.post("/api/me/watchlists/:id/items", async (req, reply) => {
    const p = idParam.safeParse(req.params);
    const body = watchlistItemSchema.safeParse(req.body);
    if (!p.success || !body.success) return bad(reply, body.error?.issues);
    if (!(await ownList(req.user.id, p.data.id)))
      return reply.code(404).send({ error: "not_found" });
    const symbol = body.data.symbol;
    if (!(await market.asset(symbol))) {
      return reply.code(422).send({ error: "unknown_symbol", message: `Unknown symbol ${symbol}` });
    }
    const [stats] = await db
      .select({ n: sql<number>`count(*)::int`, top: max(watchlistItems.position) })
      .from(watchlistItems)
      .where(eq(watchlistItems.watchlistId, p.data.id));
    if ((stats?.n ?? 0) >= MAX_WATCHLIST_ITEMS) {
      return reply
        .code(422)
        .send({ error: "limit", message: `Up to ${MAX_WATCHLIST_ITEMS} symbols per list` });
    }
    await db
      .insert(watchlistItems)
      .values({ watchlistId: p.data.id, symbol, position: (stats?.top ?? -1) + 1 })
      .onConflictDoNothing();
    return reply.code(201).send({ ok: true });
  });

  app.delete("/api/me/watchlists/:id/items/:symbol", async (req, reply) => {
    const p = z.object({ id: z.uuid(), symbol: z.string().max(12) }).safeParse(req.params);
    if (!p.success) return bad(reply, p.error.issues);
    if (!(await ownList(req.user.id, p.data.id)))
      return reply.code(404).send({ error: "not_found" });
    await db
      .delete(watchlistItems)
      .where(
        and(
          eq(watchlistItems.watchlistId, p.data.id),
          eq(watchlistItems.symbol, normalizeSymbol(p.data.symbol)),
        ),
      );
    return reply.code(204).send();
  });

  // --- dashboard layout --------------------------------------------------------------------

  app.get("/api/me/dashboard", async (req): Promise<{ dashboard: Dashboard | null }> => {
    const [row] = await db.select().from(dashboards).where(eq(dashboards.userId, req.user.id));
    if (!row) return { dashboard: null };
    const parsed = dashboardSchema.safeParse({ widgets: row.widgets, layouts: row.layouts });
    return { dashboard: parsed.success ? parsed.data : null };
  });

  app.put("/api/me/dashboard", async (req, reply) => {
    const body = dashboardSchema.safeParse(req.body);
    if (!body.success) return bad(reply, body.error.issues);
    if (JSON.stringify(body.data).length > 64_000) {
      return reply.code(413).send({ error: "too_large" });
    }
    const ids = new Set(body.data.widgets.map((w) => w.id));
    if (ids.size !== body.data.widgets.length) return bad(reply, "duplicate widget ids");
    await db
      .insert(dashboards)
      .values({ userId: req.user.id, widgets: body.data.widgets, layouts: body.data.layouts })
      .onConflictDoUpdate({
        target: dashboards.userId,
        set: { widgets: body.data.widgets, layouts: body.data.layouts, updatedAt: new Date() },
      });
    return { ok: true };
  });

  app.delete("/api/me/dashboard", async (req, reply) => {
    await db.delete(dashboards).where(eq(dashboards.userId, req.user.id));
    return reply.code(204).send();
  });

  // --- events across holdings and watchlists ----------------------------------------------

  app.get("/api/me/events-feed", async (req, reply): Promise<EventsFeed | undefined> => {
    const q = z
      .object({
        past: z.coerce.number().int().min(0).max(90).default(30),
        ahead: z.coerce.number().int().min(0).max(120).default(45),
      })
      .safeParse(req.query);
    if (!q.success) return bad(reply, q.error.issues);
    const held = await heldSymbols(db, req.user.id);
    const watched = (await listWatchlists(db, req.user.id)).flatMap((l) => l.symbols);
    const symbols = [...new Set([...held, ...watched])]
      .filter((s) => SYMBOL_RE.test(s))
      .slice(0, FEED_SYMBOLS);
    if (!intel.configured) {
      return { events: [], symbols, warnings: ["market-intel is not configured"] };
    }
    const now = clock().getTime();
    const from = new Date(now - q.data.past * 86_400_000);
    const to = new Date(now + q.data.ahead * 86_400_000);
    const warnings: string[] = [];
    const results = await mapLimit(symbols, 4, async (s) => {
      try {
        return (await intel.events(s, from, to)).events.map((e) => ({ ...e, symbol: s }));
      } catch (err) {
        if (err instanceof IntelUnavailable) {
          if (err.reason === "unreachable") warnings.push("market-intel is not reachable");
          // ETFs and funds have no SEC filings: skip quietly
          return [];
        }
        throw err;
      }
    });
    return {
      events: results.flat().sort((a, b) => a.date.localeCompare(b.date)),
      symbols,
      warnings: [...new Set(warnings)],
    };
  });
}
