import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** Money: numeric(20,2). Drizzle returns strings, so values never pass through a float. */
const money = (name: string) => numeric(name, { precision: 20, scale: 2 });

// ---------------------------------------------------------------------------------------------
// Better Auth tables. Field names follow Better Auth's model; tables are plural snake_case.
// ---------------------------------------------------------------------------------------------

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  name: text("name").notNull().default(""),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("sessions_user_id_idx").on(t.userId)],
);

/** Better Auth's "account" model (sign-in methods). Unrelated to paper trading accounts. */
export const authAccounts = pgTable(
  "auth_accounts",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("auth_accounts_user_id_idx").on(t.userId)],
);

export const verifications = pgTable(
  "verifications",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("verifications_identifier_idx").on(t.identifier)],
);

/** Model-name → table map handed to Better Auth's Drizzle adapter. */
export const authSchema = {
  user: users,
  session: sessions,
  account: authAccounts,
  verification: verifications,
};

// ---------------------------------------------------------------------------------------------
// Paper trading
// ---------------------------------------------------------------------------------------------

export const paperAccountStatus = pgEnum("paper_account_status", ["active", "archived"]);

/** One active account per user; a reset archives it and opens a new one (history is kept). */
export const paperAccounts = pgTable(
  "paper_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: paperAccountStatus("status").notNull().default("active"),
    startingBalance: money("starting_balance").notNull(),
    /** Cached sum of ledger_entries.amount, updated in the same transaction as each entry. */
    cash: money("cash").notNull(),
    createdAt: createdAt(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    index("paper_accounts_user_id_idx").on(t.userId),
    uniqueIndex("paper_accounts_one_active_per_user")
      .on(t.userId)
      .where(sql`${t.status} = 'active'`),
  ],
);

export const ledgerEntryKind = pgEnum("ledger_entry_kind", [
  "deposit",
  "buy",
  "sell",
  "dividend",
  "split_adjust",
  "reset",
]);

/** Append-only cash movements. An account's cash always equals the sum of its entries. */
export const ledgerEntries = pgTable(
  "ledger_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => paperAccounts.id, { onDelete: "cascade" }),
    kind: ledgerEntryKind("kind").notNull(),
    amount: money("amount").notNull(),
    note: text("note"),
    createdAt: createdAt(),
  },
  (t) => [index("ledger_entries_account_id_idx").on(t.accountId, t.createdAt)],
);
