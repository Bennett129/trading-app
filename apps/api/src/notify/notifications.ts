import type { Notification, NotificationKind } from "@trading/shared";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { notifications } from "../db/schema.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface NewNotification {
  userId: string;
  kind: NotificationKind;
  title: string;
  body: string;
  link?: string | null;
  createdAt?: Date;
}

/** Records in-app notifications. Pass a transaction so they commit with what they describe. */
export async function notify(db: Db | Tx, items: NewNotification | NewNotification[]) {
  const list = Array.isArray(items) ? items : [items];
  if (list.length === 0) return;
  await db.insert(notifications).values(list.map((n) => ({ ...n, link: n.link ?? null })));
}

const toDto = (n: typeof notifications.$inferSelect): Notification => ({
  id: n.id,
  kind: n.kind,
  title: n.title,
  body: n.body,
  link: n.link,
  createdAt: n.createdAt.toISOString(),
  readAt: n.readAt?.toISOString() ?? null,
});

export async function listNotifications(db: Db, userId: string, limit = 30) {
  const rows = await db
    .select()
    .from(notifications)
    .where(eq(notifications.userId, userId))
    .orderBy(desc(notifications.createdAt))
    .limit(Math.min(limit, 100));
  const [count] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
  return { notifications: rows.map(toDto), unread: count?.n ?? 0 };
}

/** Marks the given notifications (or all of them) as read. */
export async function markRead(db: Db, userId: string, ids: string[] | "all", at: Date) {
  await db
    .update(notifications)
    .set({ readAt: at })
    .where(
      and(
        eq(notifications.userId, userId),
        isNull(notifications.readAt),
        ids === "all" ? undefined : inArray(notifications.id, ids),
      ),
    );
}
