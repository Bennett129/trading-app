import {
  addDays,
  type Calendar,
  type CalendarDay,
  calendarQuerySchema,
  createNoteSchema,
  type Note,
  nyParts,
  nyTime,
  SYMBOL_RE,
} from "@trading/shared";
import { and, asc, eq, gte, inArray, lt, lte, ne } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, preHandlerHookHandler } from "fastify";
import { z } from "zod";
import type { Db } from "../db/client.js";
import {
  equitySnapshots,
  fills,
  ledgerEntries,
  notes,
  notifications,
  paperAccounts,
} from "../db/schema.js";
import type { TradingEngine } from "../engine/trading.js";
import { IntelUnavailable } from "../intel/client.js";
import type { IntelService } from "../intel/service.js";
import { heldSymbols, listWatchlists, mapLimit } from "./dashboard.js";

const nyDate = (d: Date) => nyParts(d).date;
const round2 = (n: number) => Math.round(n * 100) / 100;

const toNote = (n: typeof notes.$inferSelect): Note => ({
  id: n.id,
  date: n.date,
  symbol: n.symbol,
  body: n.body,
  createdAt: n.createdAt.toISOString(),
});

/**
 * Daily P&L from equity snapshots: each day's end is its last snapshot (live value for today),
 * its start is the previous trading day's end on the same account (or the starting balance).
 */
export async function buildDays(
  db: Db,
  userId: string,
  from: string,
  to: string,
  today: string,
  liveEquity: number | null,
): Promise<CalendarDay[]> {
  const accounts = await db.select().from(paperAccounts).where(eq(paperAccounts.userId, userId));
  if (accounts.length === 0) return [];
  const snaps = await db
    .select()
    .from(equitySnapshots)
    .where(
      and(
        inArray(
          equitySnapshots.accountId,
          accounts.map((a) => a.id),
        ),
        gte(equitySnapshots.at, nyTime(addDays(from, -14))),
        lt(equitySnapshots.at, nyTime(addDays(to, 1))),
      ),
    )
    .orderBy(asc(equitySnapshots.at));

  // account → date → last equity that day
  const ends = new Map<string, Map<string, { equity: number; at: number }>>();
  for (const s of snaps) {
    const byDate = ends.get(s.accountId) ?? new Map();
    byDate.set(nyDate(s.at), { equity: Number(s.equity), at: s.at.getTime() });
    ends.set(s.accountId, byDate);
  }
  const active = accounts.find((a) => a.status === "active");
  if (active && liveEquity != null && today >= from && today <= to) {
    const byDate = ends.get(active.id) ?? new Map();
    byDate.set(today, { equity: liveEquity, at: Date.now() });
    ends.set(active.id, byDate);
  }

  const days = new Map<string, CalendarDay & { lastAt: number }>();
  for (const account of accounts) {
    const byDate = ends.get(account.id);
    if (!byDate) continue;
    const dates = [...byDate.keys()].sort();
    let prev = Number(account.startingBalance);
    for (const date of dates) {
      const end = byDate.get(date) as { equity: number; at: number };
      if (date >= from && date <= to) {
        const pnl = end.equity - prev;
        const d = days.get(date);
        if (!d) {
          days.set(date, {
            date,
            startEquity: prev,
            endEquity: end.equity,
            pnl,
            pnlPct: null,
            live: date === today,
            lastAt: end.at,
          });
        } else {
          d.pnl += pnl;
          if (end.at > d.lastAt) {
            d.endEquity = end.equity;
            d.lastAt = end.at;
          }
          d.startEquity = d.endEquity - d.pnl;
        }
      }
      prev = end.equity;
    }
  }
  return [...days.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(({ lastAt: _lastAt, ...d }) => ({
      ...d,
      startEquity: round2(d.startEquity),
      endEquity: round2(d.endEquity),
      pnl: round2(d.pnl),
      pnlPct: d.startEquity > 0 ? d.pnl / d.startEquity : null,
    }));
}

export async function calendarRoutes(
  app: FastifyInstance,
  {
    db,
    engine,
    intel,
    requireUser,
    clock = () => new Date(),
  }: {
    db: Db;
    engine: TradingEngine;
    intel: IntelService;
    requireUser: preHandlerHookHandler;
    clock?: () => Date;
  },
) {
  app.addHook("preHandler", requireUser);
  const bad = (reply: FastifyReply, issues: unknown) =>
    reply.code(400).send({ error: "invalid_request", issues });

  app.get("/api/me/calendar", async (req, reply): Promise<Calendar | undefined> => {
    const q = calendarQuerySchema.safeParse(req.query);
    if (!q.success) return bad(reply, q.error.issues);
    const { from, to } = q.data;
    const userId = req.user.id;
    const today = nyDate(clock());
    const start = nyTime(from);
    const end = nyTime(addDays(to, 1));

    const live =
      today >= from && today <= to
        ? await engine.portfolio(userId).then(
            (p) => p.equity,
            () => null,
          )
        : null;

    const accounts = await db
      .select({ id: paperAccounts.id })
      .from(paperAccounts)
      .where(eq(paperAccounts.userId, userId));
    const ids = accounts.map((a) => a.id);

    const [days, fillRows, cashRows, notifRows, noteRows] = await Promise.all([
      buildDays(db, userId, from, to, today, live),
      ids.length
        ? db
            .select()
            .from(fills)
            .where(
              and(
                inArray(fills.accountId, ids),
                gte(fills.createdAt, start),
                lt(fills.createdAt, end),
              ),
            )
            .orderBy(asc(fills.createdAt))
        : [],
      ids.length
        ? db
            .select()
            .from(ledgerEntries)
            .where(
              and(
                inArray(ledgerEntries.accountId, ids),
                inArray(ledgerEntries.kind, ["dividend", "split_adjust", "deposit", "reset"]),
                gte(ledgerEntries.createdAt, start),
                lt(ledgerEntries.createdAt, end),
              ),
            )
            .orderBy(asc(ledgerEntries.createdAt))
        : [],
      db
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.userId, userId),
            ne(notifications.kind, "fill"), // fills are listed from the fills table
            gte(notifications.createdAt, start),
            lt(notifications.createdAt, end),
          ),
        )
        .orderBy(asc(notifications.createdAt))
        .limit(500),
      db
        .select()
        .from(notes)
        .where(and(eq(notes.userId, userId), gte(notes.date, from), lte(notes.date, to)))
        .orderBy(asc(notes.date), asc(notes.createdAt)),
    ]);

    // Earnings, dividends and splits for what the user holds or watches.
    const warnings: string[] = [];
    let events: Calendar["events"] = [];
    if (intel.configured) {
      const symbols = [
        ...new Set([
          ...(await heldSymbols(db, userId)),
          ...(await listWatchlists(db, userId)).flatMap((l) => l.symbols),
        ]),
      ]
        .filter((s) => SYMBOL_RE.test(s))
        .slice(0, 20);
      const results = await mapLimit(symbols, 4, async (s) => {
        try {
          const r = await intel.events(s, start, nyTime(to), { corporateOnly: true });
          return r.events.map((e) => ({ ...e, symbol: s }));
        } catch (err) {
          if (err instanceof IntelUnavailable) {
            if (err.reason === "unreachable") warnings.push("market-intel is not reachable");
            return [];
          }
          throw err;
        }
      });
      events = results.flat().sort((a, b) => a.date.localeCompare(b.date));
    } else {
      warnings.push("Earnings and dividend dates need market-intel (MARKET_INTEL_URL)");
    }

    return {
      from,
      to,
      days,
      fills: fillRows.map((f) => ({
        id: f.id,
        date: nyDate(f.createdAt),
        at: f.createdAt.toISOString(),
        symbol: f.symbol,
        side: f.side,
        qty: f.qty,
        price: f.price,
        amount: f.amount,
      })),
      cash: cashRows.map((c) => ({
        date: nyDate(c.createdAt),
        kind: c.kind as "dividend" | "split_adjust" | "deposit" | "reset",
        amount: c.amount,
        note: c.note,
      })),
      notifications: notifRows.map((n) => ({
        date: nyDate(n.createdAt),
        kind: n.kind,
        title: n.title,
        body: n.body,
        link: n.link,
      })),
      notes: noteRows.map(toNote),
      events,
      warnings: [...new Set(warnings)],
    };
  });

  /** Intraday equity for one day (all of the user's accounts), for the day drawer. */
  app.get("/api/me/calendar/day/:date", async (req, reply) => {
    const p = z.object({ date: z.iso.date() }).safeParse(req.params);
    if (!p.success) return bad(reply, p.error.issues);
    const accounts = await db
      .select({ id: paperAccounts.id })
      .from(paperAccounts)
      .where(eq(paperAccounts.userId, req.user.id));
    if (accounts.length === 0) return { date: p.data.date, points: [] };
    const rows = await db
      .select({ at: equitySnapshots.at, equity: equitySnapshots.equity })
      .from(equitySnapshots)
      .where(
        and(
          inArray(
            equitySnapshots.accountId,
            accounts.map((a) => a.id),
          ),
          gte(equitySnapshots.at, nyTime(p.data.date)),
          lt(equitySnapshots.at, nyTime(addDays(p.data.date, 1))),
        ),
      )
      .orderBy(asc(equitySnapshots.at));
    return {
      date: p.data.date,
      points: rows.map((r) => ({ t: Math.floor(r.at.getTime() / 1000), equity: Number(r.equity) })),
    };
  });

  // --- notes ---------------------------------------------------------------------------------

  app.get("/api/me/notes", async (req, reply) => {
    const q = z.object({ symbol: z.string().max(12).optional() }).safeParse(req.query);
    if (!q.success) return bad(reply, q.error.issues);
    const rows = await db
      .select()
      .from(notes)
      .where(
        and(
          eq(notes.userId, req.user.id),
          q.data.symbol ? eq(notes.symbol, q.data.symbol.toUpperCase()) : undefined,
        ),
      )
      .orderBy(asc(notes.date))
      .limit(500);
    return { notes: rows.map(toNote) };
  });

  app.post("/api/me/notes", async (req, reply) => {
    const body = createNoteSchema.safeParse(req.body);
    if (!body.success) return bad(reply, body.error.issues);
    const [row] = await db
      .insert(notes)
      .values({
        userId: req.user.id,
        date: body.data.date,
        symbol: body.data.symbol ?? null,
        body: body.data.body,
      })
      .returning();
    return reply.code(201).send(toNote(row as typeof notes.$inferSelect));
  });

  app.delete("/api/me/notes/:id", async (req, reply) => {
    const p = z.object({ id: z.uuid() }).safeParse(req.params);
    if (!p.success) return bad(reply, p.error.issues);
    const deleted = await db
      .delete(notes)
      .where(and(eq(notes.id, p.data.id), eq(notes.userId, req.user.id)))
      .returning({ id: notes.id });
    if (deleted.length === 0) return reply.code(404).send({ error: "not_found" });
    return reply.code(204).send();
  });
}
