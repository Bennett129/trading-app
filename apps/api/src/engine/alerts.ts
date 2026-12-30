/**
 * Price and trendline alerts. Checked against live quotes every tick and against 1-minute bars
 * once a minute, so a spike between polls still fires a "touch" alert, and "close" alerts only
 * fire on a completed bar closing beyond the line.
 */
import {
  type Alert,
  type Bar,
  type CreateAlert,
  createAlertSchema,
  lineValueAt,
  normalizeSymbol,
  SYMBOL_RE,
  type UpdateAlert,
  updateAlertSchema,
} from "@trading/shared";
import { and, desc, eq, lte } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Db } from "../db/client.js";
import { alerts, users } from "../db/schema.js";
import type { MarketService } from "../market/service.js";
import { alertEmail, type Mailer } from "../notify/email.js";
import { notify } from "../notify/notifications.js";
import { NotFoundError, OrderRejectedError } from "./trading.js";

type AlertRow = typeof alerts.$inferSelect;

const BAR_CHECK_MS = 60_000;
/** Plenty for one person; stops a runaway client from creating thousands. */
const MAX_ACTIVE_PER_USER = 200;

const toDto = (a: AlertRow): Alert => ({
  id: a.id,
  symbol: a.symbol,
  kind: a.kind,
  price: a.price,
  anchors: a.anchors ?? null,
  direction: a.direction,
  trigger: a.trigger,
  status: a.status,
  email: a.email,
  note: a.note,
  createdAt: a.createdAt.toISOString(),
  expiresAt: a.expiresAt?.toISOString() ?? null,
  triggeredAt: a.triggeredAt?.toISOString() ?? null,
  triggeredPrice: a.triggeredPrice,
});

const fmt = (n: number) => n.toFixed(2);
const crossed = (direction: "above" | "below", price: number, line: number) =>
  direction === "above" ? price >= line : price <= line;

export class AlertService {
  private lastBarCheck = 0;
  /**
   * Active alerts, kept in memory so checking prices doesn't query the database every tick (which
   * would keep a scale-to-zero Postgres awake). Null means "load again". Every write goes through
   * this service, and the API runs as one process.
   */
  private active: AlertRow[] | null = null;
  private version = 0;

  constructor(
    private readonly db: Db,
    private readonly market: MarketService,
    private readonly mailer: Mailer | undefined,
    private readonly webOrigin: string,
    private readonly clock: () => Date = () => new Date(),
    private readonly log?: FastifyBaseLogger,
  ) {}

  private changed() {
    this.version++;
    this.active = null;
  }

  private async activeAlerts(): Promise<AlertRow[]> {
    if (this.active) return this.active;
    const version = this.version;
    const rows = await this.db.select().from(alerts).where(eq(alerts.status, "active"));
    // Changed while loading: use these rows once, but load again next time.
    if (version === this.version) this.active = rows;
    return rows;
  }

  // -------------------------------------------------------------------------------------------
  // CRUD
  // -------------------------------------------------------------------------------------------

  async list(userId: string, opts: { symbol?: string; status?: "active" | "all" } = {}) {
    const rows = await this.db
      .select()
      .from(alerts)
      .where(
        and(
          eq(alerts.userId, userId),
          opts.symbol ? eq(alerts.symbol, normalizeSymbol(opts.symbol)) : undefined,
          opts.status === "active" ? eq(alerts.status, "active") : undefined,
        ),
      )
      .orderBy(desc(alerts.createdAt))
      .limit(500);
    return rows.map(toDto);
  }

  /** Infers "above"/"below" from where the line sits relative to the current price. */
  private async inferDirection(symbol: string, line: number) {
    const snap = (await this.market.snapshots([symbol]))[symbol];
    if (!snap) throw new OrderRejectedError(`No price available for ${symbol} right now`);
    return line >= snap.price ? ("above" as const) : ("below" as const);
  }

  async create(userId: string, input: CreateAlert): Promise<Alert> {
    const parsed = createAlertSchema.safeParse(input);
    if (!parsed.success)
      throw new OrderRejectedError(parsed.error.issues[0]?.message ?? "Invalid alert");
    const a = parsed.data;
    const symbol = normalizeSymbol(a.symbol);
    if (!SYMBOL_RE.test(symbol) || !(await this.market.asset(symbol))) {
      throw new OrderRejectedError(`Unknown symbol ${symbol}`);
    }
    const active = await this.db
      .select({ id: alerts.id })
      .from(alerts)
      .where(and(eq(alerts.userId, userId), eq(alerts.status, "active")));
    if (active.length >= MAX_ACTIVE_PER_USER) {
      throw new OrderRejectedError(`You can have up to ${MAX_ACTIVE_PER_USER} active alerts`);
    }
    const now = this.clock();
    const line = lineValueAt(
      { kind: a.kind, price: a.price ?? null, anchors: a.anchors ?? null },
      Math.floor(now.getTime() / 1000),
    );
    if (line == null || !(line > 0)) throw new OrderRejectedError("The line must be above $0 now");
    const direction = a.direction ?? (await this.inferDirection(symbol, line));
    const [row] = await this.db
      .insert(alerts)
      .values({
        userId,
        symbol,
        kind: a.kind,
        price: a.kind === "price" ? a.price : null,
        anchors: a.kind === "trendline" ? a.anchors : null,
        direction,
        trigger: a.trigger,
        email: a.email,
        note: a.note ?? null,
        expiresAt: a.expiresAt ? new Date(a.expiresAt) : null,
        createdAt: now,
        armedAt: now,
      })
      .returning();
    this.changed();
    if (!row) throw new Error("alert insert returned no row");
    return toDto(row);
  }

  async update(userId: string, id: string, input: UpdateAlert): Promise<Alert> {
    const parsed = updateAlertSchema.safeParse(input);
    if (!parsed.success)
      throw new OrderRejectedError(parsed.error.issues[0]?.message ?? "Invalid alert");
    const u = parsed.data;
    const [existing] = await this.db
      .select()
      .from(alerts)
      .where(and(eq(alerts.id, id), eq(alerts.userId, userId)));
    if (!existing) throw new NotFoundError("alert not found");
    if (u.price && existing.kind !== "price")
      throw new OrderRejectedError("Trendlines move by their points");
    if (u.anchors && existing.kind !== "trendline")
      throw new OrderRejectedError("Price alerts move by price");

    const now = this.clock();
    const moved = Boolean(u.price || u.anchors);
    const rearm = u.status === "active" || (moved && existing.status === "active");
    let direction = u.direction ?? existing.direction;
    // A moved line keeps its meaning relative to the price: re-infer unless set explicitly.
    if (moved && !u.direction) {
      const line = lineValueAt(
        {
          kind: existing.kind,
          price: u.price ?? existing.price,
          anchors: u.anchors ?? existing.anchors ?? null,
        },
        Math.floor(now.getTime() / 1000),
      );
      if (line == null || !(line > 0))
        throw new OrderRejectedError("The line must be above $0 now");
      direction = await this.inferDirection(existing.symbol, line);
    }
    const [row] = await this.db
      .update(alerts)
      .set({
        ...(u.price ? { price: u.price } : {}),
        ...(u.anchors ? { anchors: u.anchors } : {}),
        direction,
        ...(u.trigger ? { trigger: u.trigger } : {}),
        ...(u.email !== undefined ? { email: u.email } : {}),
        ...(u.note !== undefined ? { note: u.note } : {}),
        ...(u.expiresAt !== undefined
          ? { expiresAt: u.expiresAt ? new Date(u.expiresAt) : null }
          : {}),
        ...(u.status ? { status: u.status } : {}),
        ...(rearm ? { armedAt: now, triggeredAt: null, triggeredPrice: null } : {}),
      })
      .where(eq(alerts.id, id))
      .returning();
    this.changed();
    if (!row) throw new NotFoundError("alert not found");
    return toDto(row);
  }

  async remove(userId: string, id: string) {
    const deleted = await this.db
      .delete(alerts)
      .where(and(eq(alerts.id, id), eq(alerts.userId, userId)))
      .returning({ id: alerts.id });
    this.changed();
    if (deleted.length === 0) throw new NotFoundError("alert not found");
  }

  // -------------------------------------------------------------------------------------------
  // Checking
  // -------------------------------------------------------------------------------------------

  /** One pass over active alerts. Returns how many fired. */
  async tick(): Promise<number> {
    const now = this.clock();
    let active = await this.activeAlerts();
    if (active.some((a) => a.expiresAt && a.expiresAt <= now)) {
      await this.db
        .update(alerts)
        .set({ status: "expired" })
        .where(and(eq(alerts.status, "active"), lte(alerts.expiresAt, now)));
      this.changed();
      active = await this.activeAlerts();
    }
    if (active.length === 0) return 0;

    const session = (await this.market.status()).session;
    if (session === "closed") return 0;

    const symbols = [...new Set(active.map((a) => a.symbol))];
    const snaps = await this.snapshots(symbols);
    const t = Math.floor(now.getTime() / 1000);
    let fired = 0;
    const remaining: AlertRow[] = [];
    for (const a of active) {
      const snap = snaps[a.symbol];
      const line = lineValueAt(a, t);
      if (a.trigger === "touch" && snap && line != null && crossed(a.direction, snap.price, line)) {
        if (await this.fire(a, snap.price, line, now)) fired++;
      } else {
        remaining.push(a);
      }
    }

    if (now.getTime() - this.lastBarCheck >= BAR_CHECK_MS && remaining.length) {
      this.lastBarCheck = now.getTime();
      fired += await this.checkBars(remaining, now);
    }
    return fired;
  }

  private async snapshots(symbols: string[]) {
    const out: Awaited<ReturnType<MarketService["snapshots"]>> = {};
    for (let i = 0; i < symbols.length; i += 50) {
      Object.assign(out, await this.market.snapshots(symbols.slice(i, i + 50)));
    }
    return out;
  }

  private async checkBars(list: AlertRow[], now: Date): Promise<number> {
    let fired = 0;
    const bySymbol = new Map<string, AlertRow[]>();
    for (const a of list) bySymbol.set(a.symbol, [...(bySymbol.get(a.symbol) ?? []), a]);
    for (const [symbol, group] of bySymbol) {
      const earliest = Math.min(...group.map((a) => a.armedAt.getTime()));
      const start = new Date(Math.max(earliest, now.getTime() - 24 * 3600_000));
      let bars: Bar[];
      try {
        bars = await this.market.provider.bars(symbol, "1Min", start, now);
      } catch (err) {
        this.log?.warn({ err, symbol }, "alert bar check failed");
        continue;
      }
      const nowSec = now.getTime() / 1000;
      for (const a of group) {
        const armed = a.armedAt.getTime() / 1000;
        for (const bar of bars) {
          if (bar.t < armed) continue;
          if (a.trigger === "close" && bar.t + 60 > nowSec) continue; // bar not finished yet
          const line = lineValueAt(a, a.trigger === "close" ? bar.t + 60 : bar.t);
          if (line == null) continue;
          const price = a.trigger === "close" ? bar.c : a.direction === "above" ? bar.h : bar.l;
          if (crossed(a.direction, price, line)) {
            if (await this.fire(a, a.trigger === "close" ? bar.c : line, line, now)) fired++;
            break;
          }
        }
      }
    }
    return fired;
  }

  /** Marks the alert triggered (once), records a notification, then emails if asked. */
  private async fire(a: AlertRow, price: number, line: number, now: Date): Promise<boolean> {
    const title = `${a.symbol} ${a.direction === "above" ? "rose above" : "fell below"} $${fmt(line)}`;
    const how = a.trigger === "close" ? "A 1-minute bar closed" : "The price traded";
    const body = `${how} at $${fmt(price)}${a.kind === "trendline" ? " (trendline alert)" : ""}.${a.note ? ` Note: ${a.note}` : ""}`;
    const link = `/stocks/${encodeURIComponent(a.symbol)}`;

    const claimed = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(alerts)
        .set({ status: "triggered", triggeredAt: now, triggeredPrice: price.toFixed(4) })
        .where(and(eq(alerts.id, a.id), eq(alerts.status, "active")))
        .returning();
      if (!row) return false;
      await notify(tx, { userId: a.userId, kind: "alert", title, body, link, createdAt: now });
      return true;
    });
    this.changed();
    if (!claimed) return false;

    if (a.email && this.mailer) {
      try {
        const [user] = await this.db
          .select({ email: users.email })
          .from(users)
          .where(eq(users.id, a.userId));
        if (user) {
          await this.mailer.send(
            user.email,
            alertEmail({ title, body, url: `${this.webOrigin}${link}` }),
          );
        }
      } catch (err) {
        // The in-app notification already exists; a failed email shouldn't undo the alert.
        this.log?.error({ err, alertId: a.id }, "alert email failed");
      }
    }
    return true;
  }
}

/** Runs `tick` every 10 s without overlapping passes. */
export function scheduleAlerts(service: AlertService, log?: FastifyBaseLogger) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await service.tick();
    } catch (err) {
      log?.error({ err }, "alert tick failed");
    } finally {
      running = false;
    }
  }, 10_000);
  timer.unref();
  return () => clearInterval(timer);
}
