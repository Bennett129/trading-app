import {
  endpointTail,
  type PushDevice,
  type PushPayload,
  type PushSubscribe,
} from "@trading/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import { sendNotification, WebPushError } from "web-push";
import type { Db } from "../db/client.js";
import { notifications, pushSubscriptions } from "../db/schema.js";
import { onNotify } from "./notifications.js";

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  /** mailto: or https: contact the push services can use about this server. */
  subject: string;
}

export interface PushTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** Sends one encrypted payload; resolves with the push service's status code. */
export type PushSender = (
  target: PushTarget,
  payload: string,
  vapid: VapidConfig,
) => Promise<{ statusCode: number }>;

const webPushSender: PushSender = (target, payload, vapid) =>
  sendNotification(target, payload, {
    vapidDetails: vapid,
    TTL: 4 * 60 * 60, // a price alert older than 4 hours isn't worth showing
    urgency: "high",
  });

/** Notifications older than this when the sender sees them are marked handled but not pushed. */
const PUSH_WINDOW_MS = 15 * 60 * 1000;
const BATCH = 200;
/**
 * How long to keep polling after a notification is written: long enough for its transaction to
 * commit. Outside this window the sender leaves the database alone.
 */
const POLL_AFTER_NOTIFY_MS = 30_000;
/** Give up on a subscription after this many consecutive non-permanent failures. */
const MAX_FAILURES = 10;

/**
 * Web push. Notifications are written by the engine/alerts inside their transactions; this
 * sender polls for unpushed rows for a short while after each write, so a rolled-back change never
 * sends a push and an idle app never queries the database.
 * Payloads are encrypted for each browser (RFC 8291), so the push service can't read them.
 */
export class PushService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private pollUntil = 0;
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly db: Db,
    private readonly vapid: VapidConfig | null,
    private readonly log?: FastifyBaseLogger,
    private readonly send: PushSender = webPushSender,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  get enabled() {
    return this.vapid !== null;
  }

  get publicKey() {
    return this.vapid?.publicKey ?? null;
  }

  /** Saves (or moves to this user) a browser subscription. */
  async subscribe(userId: string, sub: PushSubscribe): Promise<string> {
    const values = {
      userId,
      endpoint: sub.endpoint,
      p256dh: sub.keys.p256dh,
      auth: sub.keys.auth,
      label: sub.label ?? null,
      failures: 0,
    };
    const [row] = await this.db
      .insert(pushSubscriptions)
      .values(values)
      .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: values })
      .returning({ id: pushSubscriptions.id });
    return row?.id ?? "";
  }

  async devices(userId: string): Promise<PushDevice[]> {
    const rows = await this.db
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, userId))
      .orderBy(pushSubscriptions.createdAt);
    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      endpointTail: endpointTail(r.endpoint),
      createdAt: r.createdAt.toISOString(),
      lastSuccessAt: r.lastSuccessAt?.toISOString() ?? null,
    }));
  }

  async removeByEndpoint(userId: string, endpoint: string) {
    await this.db
      .delete(pushSubscriptions)
      .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)));
  }

  async removeById(userId: string, id: string) {
    await this.db
      .delete(pushSubscriptions)
      .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.id, id)));
  }

  /** Sends a test notification to every device of the user; returns how many accepted it. */
  async sendTest(userId: string): Promise<number> {
    const subs = await this.db
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, userId));
    const payload: PushPayload = {
      title: "Papertrade notifications are on",
      body: "Price alerts, fills and screen matches will appear here.",
      url: "/settings",
      tag: "push-test",
      kind: "account",
    };
    const results = await Promise.all(subs.map((s) => this.deliver(s, payload)));
    return results.filter(Boolean).length;
  }

  /** Pushes everything not yet pushed. Safe to call concurrently from several API instances. */
  async flush(): Promise<number> {
    if (!this.vapid) return 0;
    // Claim a batch atomically so two instances never push the same notification.
    const claimed = await this.db.execute<{
      id: string;
      user_id: string;
      kind: string;
      title: string;
      body: string;
      link: string | null;
      created_at: string | Date;
    }>(sql`
      update ${notifications} set pushed_at = now()
      where id in (
        select id from ${notifications}
        where pushed_at is null
        order by created_at
        limit ${BATCH}
        for update skip locked
      )
      returning id, user_id, kind, title, body, link, created_at`);
    const rows = Array.from(claimed);
    const cutoff = this.clock().getTime() - PUSH_WINDOW_MS;
    const fresh = rows.filter((r) => new Date(r.created_at).getTime() >= cutoff);
    if (fresh.length === 0) return 0;

    const userIds = [...new Set(fresh.map((r) => r.user_id))];
    const subs = await this.db
      .select()
      .from(pushSubscriptions)
      .where(inArray(pushSubscriptions.userId, userIds));
    if (subs.length === 0) return 0;

    let sent = 0;
    for (const n of fresh) {
      const payload: PushPayload = {
        title: n.title,
        body: n.body,
        url: n.link ?? "/",
        tag: n.id,
        kind: n.kind,
      };
      const mine = subs.filter((s) => s.userId === n.user_id);
      const ok = await Promise.all(mine.map((s) => this.deliver(s, payload)));
      sent += ok.filter(Boolean).length;
    }
    return sent;
  }

  private async deliver(
    sub: typeof pushSubscriptions.$inferSelect,
    payload: PushPayload,
  ): Promise<boolean> {
    if (!this.vapid) return false;
    try {
      await this.send(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify(payload),
        this.vapid,
      );
      await this.db
        .update(pushSubscriptions)
        .set({ lastSuccessAt: this.clock(), failures: 0 })
        .where(eq(pushSubscriptions.id, sub.id));
      return true;
    } catch (err) {
      const status =
        err instanceof WebPushError ? err.statusCode : (err as { statusCode?: number })?.statusCode;
      if (status === 404 || status === 410) {
        // The browser unsubscribed or the subscription expired: forget it.
        await this.db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
      } else if (sub.failures + 1 >= MAX_FAILURES) {
        await this.db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
        this.log?.warn(
          { subscription: sub.id, status },
          "push subscription dropped after repeated failures",
        );
      } else {
        await this.db
          .update(pushSubscriptions)
          .set({ failures: sub.failures + 1 })
          .where(eq(pushSubscriptions.id, sub.id));
        this.log?.warn({ subscription: sub.id, status }, "push delivery failed");
      }
      return false;
    }
  }

  start(intervalMs = 3000) {
    if (!this.vapid || this.timer) return;
    const wake = () => {
      this.pollUntil = Date.now() + POLL_AFTER_NOTIFY_MS;
    };
    wake(); // pick up anything left over from before a restart
    this.unsubscribe = onNotify(wake);
    this.timer = setInterval(() => {
      if (this.running || Date.now() > this.pollUntil) return;
      this.running = true;
      this.flush()
        .catch((err) => {
          wake(); // keep trying until the database answers
          this.log?.error({ err }, "push flush failed");
        })
        .finally(() => {
          this.running = false;
        });
    }, intervalMs);
    this.timer.unref?.();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }
}
