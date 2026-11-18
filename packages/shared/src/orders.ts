import { z } from "zod";
import { DATA_SOURCES } from "./bars";

export const ORDER_SIDES = ["buy", "sell"] as const;
export const ORDER_TYPES = ["market", "limit"] as const;
export const TIME_IN_FORCE = ["day", "gtc"] as const;
export const ORDER_STATUSES = ["open", "filled", "canceled", "rejected", "expired"] as const;

export type OrderSide = (typeof ORDER_SIDES)[number];
export type OrderType = (typeof ORDER_TYPES)[number];
export type TimeInForce = (typeof TIME_IN_FORCE)[number];
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/** Decimal strings in, decimal strings out: the API never parses money as a float. */
const decimal = z.string().regex(/^\d+(\.\d+)?$/, "must be a positive decimal");
const signed = z.string().regex(/^-?\d+(\.\d+)?$/);

const positive = (s: string) => Number(s) > 0;

export const placeOrderSchema = z
  .object({
    symbol: z.string().min(1).max(12),
    side: z.enum(ORDER_SIDES),
    type: z.enum(ORDER_TYPES),
    /** Shares (fractional allowed when the asset supports it). */
    qty: decimal.refine(positive, "must be greater than 0").optional(),
    /** Dollar amount instead of shares: market orders only. */
    notional: decimal.refine(positive, "must be greater than 0").optional(),
    limitPrice: decimal.refine(positive, "must be greater than 0").optional(),
    tif: z.enum(TIME_IN_FORCE).default("day"),
    /** Client-generated id so a double-clicked submit can't place two orders. */
    clientOrderId: z.string().min(8).max(64).optional(),
  })
  .superRefine((o, ctx) => {
    if (!o.qty === !o.notional) {
      ctx.addIssue({ code: "custom", path: ["qty"], message: "give either qty or notional" });
    }
    if (o.notional && o.type !== "market") {
      ctx.addIssue({
        code: "custom",
        path: ["notional"],
        message: "dollar amounts are for market orders",
      });
    }
    if (o.type === "limit" && !o.limitPrice) {
      ctx.addIssue({
        code: "custom",
        path: ["limitPrice"],
        message: "limit orders need a limit price",
      });
    }
    if (o.type === "market" && o.limitPrice) {
      ctx.addIssue({
        code: "custom",
        path: ["limitPrice"],
        message: "market orders have no limit price",
      });
    }
  });
export type PlaceOrder = z.input<typeof placeOrderSchema>;

export const orderSchema = z.object({
  id: z.string(),
  symbol: z.string(),
  side: z.enum(ORDER_SIDES),
  type: z.enum(ORDER_TYPES),
  tif: z.enum(TIME_IN_FORCE),
  qty: decimal.nullable(),
  notional: decimal.nullable(),
  limitPrice: decimal.nullable(),
  status: z.enum(ORDER_STATUSES),
  filledQty: decimal,
  avgFillPrice: decimal.nullable(),
  rejectReason: z.string().nullable(),
  createdAt: z.string(),
  filledAt: z.string().nullable(),
  closedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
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
