import type { PaperAccount } from "@trading/shared";
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { equitySnapshots, ledgerEntries, orders, paperAccounts } from "../db/schema.js";

export class AccountConflictError extends Error {}
export class NoActiveAccountError extends Error {}

type AccountRow = typeof paperAccounts.$inferSelect;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export const toDto = (a: AccountRow): PaperAccount => ({
  id: a.id,
  status: a.status,
  startingBalance: a.startingBalance,
  cash: a.cash,
  createdAt: a.createdAt.toISOString(),
  archivedAt: a.archivedAt?.toISOString() ?? null,
});

/** The balance has already been validated to 2 dp, so toFixed is exact. */
const toMoney = (n: number) => n.toFixed(2);

const isUniqueViolation = (err: unknown) =>
  typeof err === "object" &&
  err !== null &&
  ((err as { code?: string }).code === "23505" ||
    (err as { cause?: { code?: string } }).cause?.code === "23505");

export async function getActiveAccount(db: Db | Tx, userId: string) {
  const [row] = await db
    .select()
    .from(paperAccounts)
    .where(and(eq(paperAccounts.userId, userId), eq(paperAccounts.status, "active")));
  return row ?? null;
}

async function open(tx: Tx, userId: string, startingBalance: number, note: string) {
  const amount = toMoney(startingBalance);
  const [account] = await tx
    .insert(paperAccounts)
    .values({ userId, startingBalance: amount, cash: amount })
    .returning();
  if (!account) throw new Error("insert returned no row");
  await tx.insert(ledgerEntries).values({ accountId: account.id, kind: "deposit", amount, note });
  // First point of the equity curve.
  await tx.insert(equitySnapshots).values({
    accountId: account.id,
    at: account.createdAt,
    kind: "close",
    equity: amount,
    cash: amount,
  });
  return account;
}

/** First-run: opens the user's paper account with the chosen starting balance. */
export async function openAccount(db: Db, userId: string, startingBalance: number) {
  try {
    return await db.transaction(async (tx) => {
      if (await getActiveAccount(tx, userId)) throw new AccountConflictError();
      return open(tx, userId, startingBalance, "Starting balance");
    });
  } catch (err) {
    // The partial unique index catches two concurrent first-run requests.
    if (isUniqueViolation(err)) throw new AccountConflictError();
    throw err;
  }
}

/** Archives the active account (its history is kept) and opens a fresh one. */
export async function resetAccount(db: Db, userId: string, startingBalance: number) {
  try {
    return await db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(paperAccounts)
        .where(and(eq(paperAccounts.userId, userId), eq(paperAccounts.status, "active")))
        .for("update");
      if (!current) throw new NoActiveAccountError();
      // Open orders belong to the old account: cancel them so they never fill.
      await tx
        .update(orders)
        .set({ status: "canceled", closedAt: new Date(), reservedCash: "0" })
        .where(and(eq(orders.accountId, current.id), eq(orders.status, "open")));
      await tx
        .update(paperAccounts)
        .set({ status: "archived", archivedAt: new Date() })
        .where(eq(paperAccounts.id, current.id));
      return open(tx, userId, startingBalance, "Starting balance (reset)");
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new AccountConflictError();
    throw err;
  }
}
