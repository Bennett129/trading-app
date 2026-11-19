import { sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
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

const qtyCol = (name: string) => numeric(name, { precision: 20, scale: 6 });
const priceCol = (name: string) => numeric(name, { precision: 20, scale: 4 });

export const orderSide = pgEnum("order_side", ["buy", "sell"]);
export const orderType = pgEnum("order_type", [
  "market",
  "limit",
  "stop",
  "stop_limit",
  "trailing_stop",
]);
export const orderClass = pgEnum("order_class", ["simple", "bracket", "oco"]);
export const timeInForce = pgEnum("time_in_force", ["day", "gtc"]);
export const orderStatus = pgEnum("order_status", [
  "held",
  "open",
  "filled",
  "canceled",
  "rejected",
  "expired",
]);

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => paperAccounts.id, { onDelete: "cascade" }),
    clientOrderId: text("client_order_id"),
    symbol: text("symbol").notNull(),
    side: orderSide("side").notNull(),
    type: orderType("type").notNull(),
    tif: timeInForce("tif").notNull().default("day"),
    /** Null for dollar (notional) orders until they fill. */
    qty: qtyCol("qty"),
    notional: money("notional"),
    limitPrice: priceCol("limit_price"),
    orderClass: orderClass("order_class").notNull().default("simple"),
    /** Stop trigger; for trailing stops, the current trigger (moves with the watermark). */
    stopPrice: priceCol("stop_price"),
    trailPercent: numeric("trail_percent", { precision: 10, scale: 4 }),
    trailPrice: priceCol("trail_price"),
    /** Trailing stops: best price seen (highest for sells, lowest for buys). */
    watermark: priceCol("watermark"),
    /** Bracket exits point at their entry order. */
    parentId: uuid("parent_id").references((): AnyPgColumn => orders.id, { onDelete: "cascade" }),
    /** Orders in one group cancel each other when one fills. */
    ocoGroup: uuid("oco_group"),
    /** Stop-limit orders: when the stop was hit and the limit became active. */
    triggeredAt: timestamp("triggered_at", { withTimezone: true }),
    /** When the order started working (bracket exits: when the entry filled). Bars before this never fill it. */
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    status: orderStatus("status").notNull().default("open"),
    filledQty: qtyCol("filled_qty").notNull().default("0"),
    avgFillPrice: priceCol("avg_fill_price"),
    /** Cash held back from buying power while a buy order is open. */
    reservedCash: money("reserved_cash").notNull().default("0"),
    rejectReason: text("reject_reason"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    filledAt: timestamp("filled_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
  },
  (t) => [
    index("orders_account_created_idx").on(t.accountId, t.createdAt),
    index("orders_open_idx").on(t.status).where(sql`${t.status} = 'open'`),
    index("orders_parent_idx").on(t.parentId),
    index("orders_oco_group_idx").on(t.ocoGroup),
    uniqueIndex("orders_client_order_id_idx").on(t.accountId, t.clientOrderId),
  ],
);

export const fills = pgTable(
  "fills",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => paperAccounts.id, { onDelete: "cascade" }),
    symbol: text("symbol").notNull(),
    side: orderSide("side").notNull(),
    qty: qtyCol("qty").notNull(),
    price: priceCol("price").notNull(),
    /** Cash moved (always positive; direction comes from side). */
    amount: money("amount").notNull(),
    /** Which price the fill used: ask, bid, trade or bar (for crossings found in 1-min bars). */
    priceSource: text("price_source").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("fills_account_created_idx").on(t.accountId, t.createdAt)],
);

export const positions = pgTable(
  "positions",
  {
    accountId: uuid("account_id")
      .notNull()
      .references(() => paperAccounts.id, { onDelete: "cascade" }),
    symbol: text("symbol").notNull(),
    qty: qtyCol("qty").notNull(),
    avgCost: numeric("avg_cost", { precision: 20, scale: 6 }).notNull(),
    realizedPnl: money("realized_pnl").notNull().default("0"),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.symbol] })],
);

export const equityKind = pgEnum("equity_kind", ["intraday", "close"]);

export const equitySnapshots = pgTable(
  "equity_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => paperAccounts.id, { onDelete: "cascade" }),
    at: timestamp("at", { withTimezone: true }).notNull(),
    kind: equityKind("kind").notNull(),
    equity: money("equity").notNull(),
    cash: money("cash").notNull(),
  },
  (t) => [index("equity_snapshots_account_at_idx").on(t.accountId, t.at)],
);

/**
 * Splits and dividends applied to an account, so the daily job is idempotent.
 * `actionId` is the vendor's id for the corporate action.
 */
export const corporateActionApplications = pgTable(
  "corporate_action_applications",
  {
    accountId: uuid("account_id")
      .notNull()
      .references(() => paperAccounts.id, { onDelete: "cascade" }),
    actionId: text("action_id").notNull(),
    kind: text("kind").notNull(),
    symbol: text("symbol").notNull(),
    detail: text("detail"),
    appliedAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.actionId] })],
);

export const alertKind = pgEnum("alert_kind", ["price", "trendline"]);
export const alertDirection = pgEnum("alert_direction", ["above", "below"]);
export const alertTrigger = pgEnum("alert_trigger", ["touch", "close"]);
export const alertStatus = pgEnum("alert_status", ["active", "triggered", "disabled", "expired"]);

/** Price and trendline alerts. They belong to the user, so they survive account resets. */
export const alerts = pgTable(
  "alerts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    symbol: text("symbol").notNull(),
    kind: alertKind("kind").notNull(),
    price: priceCol("price"),
    /** Trendlines: [{ t, price }, { t, price }] with t in Unix seconds. */
    anchors: jsonb("anchors").$type<{ t: number; price: string }[]>(),
    direction: alertDirection("direction").notNull(),
    trigger: alertTrigger("trigger").notNull().default("touch"),
    status: alertStatus("status").notNull().default("active"),
    email: boolean("email").notNull().default(false),
    note: text("note"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    /** Bars before this never fire the alert (set on create and on every re-arm or move). */
    armedAt: timestamp("armed_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    triggeredAt: timestamp("triggered_at", { withTimezone: true }),
    triggeredPrice: priceCol("triggered_price"),
  },
  (t) => [
    index("alerts_user_idx").on(t.userId, t.createdAt),
    index("alerts_active_idx").on(t.symbol).where(sql`${t.status} = 'active'`),
  ],
);

export const notificationKind = pgEnum("notification_kind", ["alert", "fill", "order", "account"]);

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: notificationKind("kind").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    link: text("link"),
    createdAt: createdAt(),
    readAt: timestamp("read_at", { withTimezone: true }),
    /** Set once the push sender has handled it (sent, or nothing to send to). */
    pushedAt: timestamp("pushed_at", { withTimezone: true }),
  },
  (t) => [
    index("notifications_user_created_idx").on(t.userId, t.createdAt),
    index("notifications_unpushed_idx").on(t.createdAt).where(sql`${t.pushedAt} is null`),
  ],
);

// --- Watchlists and dashboard ----------------------------------------------------------

export const watchlists = pgTable(
  "watchlists",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("watchlists_user_idx").on(t.userId, t.position)],
);

export const watchlistItems = pgTable(
  "watchlist_items",
  {
    watchlistId: uuid("watchlist_id")
      .notNull()
      .references(() => watchlists.id, { onDelete: "cascade" }),
    symbol: text("symbol").notNull(),
    position: integer("position").notNull().default(0),
    addedAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.watchlistId, t.symbol] })],
);

/** One dashboard per user: widget instances plus a grid layout per breakpoint. */
export const dashboards = pgTable("dashboards", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  widgets: jsonb("widgets").notNull(),
  layouts: jsonb("layouts").notNull(),
  updatedAt: updatedAt(),
});

/** Free-text notes pinned to a day (and optionally a symbol); shown on the Calendar. */
export const notes = pgTable(
  "notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** New York date, YYYY-MM-DD. */
    date: text("date").notNull(),
    symbol: text("symbol"),
    body: text("body").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("notes_user_date_idx").on(t.userId, t.date)],
);

export const savedScreens = pgTable(
  "saved_screens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    filters: jsonb("filters").notNull(),
    alert: boolean("alert").notNull().default(false),
    /** Symbols matched at the last daily run, to notify only about new ones. */
    lastMatches: jsonb("last_matches").$type<string[]>(),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("saved_screens_user_idx").on(t.userId)],
);

/** Bar replay practice sessions: the bars are frozen at creation so a replay is reproducible. */
export const replaySessions = pgTable(
  "replay_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    symbol: text("symbol").notNull(),
    timeframe: text("timeframe").notNull(),
    startDate: text("start_date").notNull(),
    bars: jsonb("bars").notNull(),
    state: jsonb("state").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("replay_sessions_user_idx").on(t.userId, t.updatedAt)],
);

/** A user's own Alpaca data key, encrypted with DATA_KEY_SECRET. Never sent back to the browser. */
export const userDataKeys = pgTable("user_data_keys", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  /** AES-256-GCM of JSON {keyId, secretKey}: base64url(iv | tag | ciphertext). */
  encrypted: text("encrypted").notNull(),
  /** Last 4 characters of the key ID, to show which key is connected. */
  hint: text("hint").notNull(),
  feed: text("feed").notNull().default("iex"),
  status: text("status").notNull().default("ok"),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: createdAt(),
});

// --- Web push ----------------------------------------------------------------------------

/** One row per browser/device that turned on push notifications. */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The browser vendor's push endpoint (unique per subscription). */
    endpoint: text("endpoint").notNull().unique(),
    /** Subscription keys used to encrypt payloads for this browser. */
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    /** Short device label shown in Settings, e.g. "Chrome on Windows". */
    label: text("label"),
    createdAt: createdAt(),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    failures: integer("failures").notNull().default(0),
  },
  (t) => [index("push_subscriptions_user_idx").on(t.userId)],
);
