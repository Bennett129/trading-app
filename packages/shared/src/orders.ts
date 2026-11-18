import { z } from "zod";
import { DATA_SOURCES } from "./bars";

export const ORDER_SIDES = ["buy", "sell"] as const;
export const ORDER_TYPES = ["market", "limit", "stop", "stop_limit", "trailing_stop"] as const;
/** simple: one order. bracket: entry + take-profit + stop-loss. oco: two exits, one cancels the other. */
export const ORDER_CLASSES = ["simple", "bracket", "oco"] as const;
export const TIME_IN_FORCE = ["day", "gtc"] as const;
/** held: a bracket exit waiting for its entry order to fill. */
export const ORDER_STATUSES = [
  "held",
  "open",
  "filled",
  "canceled",
  "rejected",
  "expired",
] as const;

export type OrderSide = (typeof ORDER_SIDES)[number];
export type OrderType = (typeof ORDER_TYPES)[number];
export type OrderClass = (typeof ORDER_CLASSES)[number];
export type TimeInForce = (typeof TIME_IN_FORCE)[number];
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_TYPE_LABEL: Record<OrderType, string> = {
  market: "Market",
  limit: "Limit",
  stop: "Stop",
  stop_limit: "Stop limit",
  trailing_stop: "Trailing stop",
};

/** Decimal strings in, decimal strings out: the API never parses money as a float. */
const decimal = z.string().regex(/^\d+(\.\d+)?$/, "must be a positive decimal");
const signed = z.string().regex(/^-?\d+(\.\d+)?$/);

const positive = (s: string) => Number(s) > 0;
const price = decimal.refine(positive, "must be greater than 0");

export const placeOrderSchema = z
  .object({
    symbol: z.string().min(1).max(12),
    side: z.enum(ORDER_SIDES),
    type: z.enum(ORDER_TYPES),
    orderClass: z.enum(ORDER_CLASSES).default("simple"),
    /** Shares (fractional allowed when the asset supports it). */
    qty: decimal.refine(positive, "must be greater than 0").optional(),
    /** Dollar amount instead of shares: simple market orders only. */
    notional: decimal.refine(positive, "must be greater than 0").optional(),
    limitPrice: price.optional(),
    /** Trigger for stop and stop-limit orders. */
    stopPrice: price.optional(),
    /** Trailing stops: distance from the best price, as a percent (e.g. "5") or in dollars. */
    trailPercent: price.optional(),
    trailPrice: price.optional(),
    /** Bracket and OCO exits. */
    takeProfit: z.object({ limitPrice: price }).optional(),
    stopLoss: z.object({ stopPrice: price, limitPrice: price.optional() }).optional(),
    tif: z.enum(TIME_IN_FORCE).default("day"),
    /** Client-generated id so a double-clicked submit can't place two orders. */
    clientOrderId: z.string().min(8).max(64).optional(),
  })
  .superRefine((o, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [path], message });
    if (!o.qty === !o.notional) issue("qty", "Give either a number of shares or a dollar amount");
    if (o.notional && (o.type !== "market" || o.orderClass !== "simple")) {
      issue("notional", "Dollar amounts are for simple market orders");
    }
    const needsLimit = o.type === "limit" || o.type === "stop_limit";
    if (needsLimit && !o.limitPrice && o.orderClass !== "oco")
      issue("limitPrice", "Enter a limit price");
    if (!needsLimit && o.limitPrice) issue("limitPrice", "This order type has no limit price");
    const needsStop = o.type === "stop" || o.type === "stop_limit";
    if (needsStop && !o.stopPrice) issue("stopPrice", "Enter a stop price");
    if (!needsStop && o.stopPrice) issue("stopPrice", "This order type has no stop price");
    if (o.type === "trailing_stop") {
      if (!o.trailPercent === !o.trailPrice)
        issue("trailPercent", "Give a trail as a percent or in dollars");
      if (o.trailPercent && (Number(o.trailPercent) < 0.1 || Number(o.trailPercent) > 50)) {
        issue("trailPercent", "Trail percent must be between 0.1 and 50");
      }
    } else if (o.trailPercent || o.trailPrice) {
      issue("trailPercent", "Only trailing stops have a trail");
    }
    if (o.orderClass === "bracket") {
      if (o.side !== "buy") issue("side", "Brackets open a position, so they start with a buy");
      if (o.type !== "market" && o.type !== "limit")
        issue("type", "Bracket entries are market or limit orders");
      if (!o.takeProfit || !o.stopLoss)
        issue("takeProfit", "A bracket needs a take-profit and a stop-loss");
    }
    if (o.orderClass === "oco") {
      if (o.side !== "sell") issue("side", "OCO exits sell shares you hold");
      if (!o.takeProfit || !o.stopLoss)
        issue("takeProfit", "OCO needs a take-profit and a stop-loss");
    }
    if (o.orderClass === "simple" && (o.takeProfit || o.stopLoss)) {
      issue("takeProfit", "Take-profit and stop-loss are for bracket or OCO orders");
    }
    if (o.stopLoss?.limitPrice && Number(o.stopLoss.limitPrice) > Number(o.stopLoss.stopPrice)) {
      issue("stopLoss", "A stop-loss limit must be at or below its stop price");
    }
    if (
      o.takeProfit &&
      o.stopLoss &&
      Number(o.takeProfit.limitPrice) <= Number(o.stopLoss.stopPrice)
    ) {
      issue("takeProfit", "Take-profit must be above the stop-loss");
    }
  });
export type PlaceOrder = z.input<typeof placeOrderSchema>;

const baseOrderSchema = z.object({
  id: z.string(),
  symbol: z.string(),
  side: z.enum(ORDER_SIDES),
  type: z.enum(ORDER_TYPES),
  orderClass: z.enum(ORDER_CLASSES),
  tif: z.enum(TIME_IN_FORCE),
  qty: decimal.nullable(),
  notional: decimal.nullable(),
  limitPrice: decimal.nullable(),
  /** For trailing stops this is the current (moving) trigger. */
  stopPrice: decimal.nullable(),
  trailPercent: decimal.nullable(),
  trailPrice: decimal.nullable(),
  /** Trailing stops: best price seen since the order was placed. */
  watermark: decimal.nullable(),
  parentId: z.string().nullable(),
  ocoGroup: z.string().nullable(),
  status: z.enum(ORDER_STATUSES),
  filledQty: decimal,
  avgFillPrice: decimal.nullable(),
  rejectReason: z.string().nullable(),
  createdAt: z.string(),
  triggeredAt: z.string().nullable(),
  filledAt: z.string().nullable(),
  closedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
});
export const orderSchema = baseOrderSchema.extend({
  /** Bracket/OCO legs created with this order. */
  legs: z.array(baseOrderSchema).optional(),
});
export type Order = z.infer<typeof orderSchema>;

export const orderPreviewSchema = z.object({
  /** Shares the order is expected to fill (for dollar orders, at the estimated price). */
  qty: decimal,
  estPrice: decimal,
  /** Cash out for buys, cash in for sells (positive). */
  estAmount: decimal,
  buyingPower: decimal,
  /** Shares owned and not already committed to open sell orders. */
  sellableQty: decimal,
  marketOpen: z.boolean(),
  warnings: z.array(z.string()),
  /** Present when the order would be rejected. */
  error: z.string().nullable(),
});
export type OrderPreview = z.infer<typeof orderPreviewSchema>;

export const fillSchema = z.object({
  id: z.string(),
  orderId: z.string(),
  symbol: z.string(),
  side: z.enum(ORDER_SIDES),
  qty: decimal,
  price: decimal,
  amount: decimal,
  priceSource: z.string(),
  createdAt: z.string(),
});
export type Fill = z.infer<typeof fillSchema>;

export const positionSchema = z.object({
  symbol: z.string(),
  qty: decimal,
  avgCost: decimal,
  costBasis: decimal,
  realizedPnl: signed,
  /** Live values; null when no price is available. */
  price: z.number().nullable(),
  marketValue: z.number().nullable(),
  unrealizedPnl: z.number().nullable(),
  unrealizedPct: z.number().nullable(),
  dayChange: z.number().nullable(),
  dayChangePct: z.number().nullable(),
});
export type Position = z.infer<typeof positionSchema>;

export const portfolioSchema = z.object({
  source: z.enum(DATA_SOURCES),
  startingBalance: decimal,
  cash: decimal,
  buyingPower: decimal,
  positionsValue: z.number(),
  equity: z.number(),
  dayChange: z.number(),
  dayChangePct: z.number().nullable(),
  totalPnl: z.number(),
  totalPnlPct: z.number(),
  positions: z.array(positionSchema),
});
export type Portfolio = z.infer<typeof portfolioSchema>;

export const EQUITY_RANGES = ["1D", "1W", "1M", "3M", "1Y", "ALL"] as const;
export type EquityRange = (typeof EQUITY_RANGES)[number];

export const equityResponseSchema = z.object({
  range: z.enum(EQUITY_RANGES),
  points: z.array(z.object({ t: z.number().int(), equity: z.number() })),
});
export type EquityResponse = z.infer<typeof equityResponseSchema>;

export const ordersResponseSchema = z.object({ orders: z.array(orderSchema) });
export const fillsResponseSchema = z.object({ fills: z.array(fillSchema) });
