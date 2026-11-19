import { z } from "zod";
import { barSchema, SYMBOL_RE } from "./bars";

export const REPLAY_TIMEFRAMES = ["1Day", "1Hour", "5Min"] as const;
export type ReplayTimeframe = (typeof REPLAY_TIMEFRAMES)[number];

/** How far a session replays after its start, and how much history it shows before it. */
export const REPLAY_SPAN: Record<
  ReplayTimeframe,
  { label: string; aheadDays: number; behindDays: number }
> = {
  "1Day": { label: "Daily bars, 1 year", aheadDays: 365, behindDays: 180 },
  "1Hour": { label: "Hourly bars, 3 months", aheadDays: 92, behindDays: 30 },
  "5Min": { label: "5-minute bars, 2 weeks", aheadDays: 14, behindDays: 3 },
};

const decimalString = z
  .string()
  .trim()
  .regex(/^\d+(\.\d+)?$/, "Use a positive number");

export const createReplaySchema = z.object({
  symbol: z.string().trim().toUpperCase().regex(SYMBOL_RE, "Not a valid ticker"),
  start: z.iso.date(),
  timeframe: z.enum(REPLAY_TIMEFRAMES).default("1Day"),
  startingCash: z.number().min(1_000).max(10_000_000).default(10_000),
});
export type CreateReplay = z.input<typeof createReplaySchema>;

export const replayOrderSchema = z.object({
  side: z.enum(["buy", "sell"]),
  type: z.enum(["market", "limit", "stop"]),
  qty: decimalString,
  limitPrice: decimalString.optional(),
  stopPrice: decimalString.optional(),
});
export type ReplayOrderInput = z.infer<typeof replayOrderSchema>;

const order = z.object({
  id: z.string(),
  side: z.enum(["buy", "sell"]),
  type: z.enum(["market", "limit", "stop"]),
  qty: z.string(),
  limitPrice: z.string().nullable(),
  stopPrice: z.string().nullable(),
  placedAt: z.number(),
  status: z.enum(["open", "filled", "canceled", "rejected"]),
  reason: z.string().optional(),
});

export const replayViewSchema = z.object({
  id: z.string(),
  symbol: z.string(),
  timeframe: z.enum(REPLAY_TIMEFRAMES),
  start: z.string(),
  /** Bars up to and including the cursor only: the future is never sent. */
  bars: z.array(barSchema),
  totalBars: z.number(),
  /** Index of the first bar after the start date (bars before it are context). */
  startIndex: z.number(),
  done: z.boolean(),
  startingCash: z.string(),
  cash: z.string(),
  position: z.object({ qty: z.string(), avgCost: z.string(), realizedPnl: z.string() }),
  equity: z.number(),
  orders: z.array(order),
  fills: z.array(
    z.object({
      orderId: z.string(),
      bar: z.number(),
      t: z.number(),
      side: z.enum(["buy", "sell"]),
      qty: z.string(),
      price: z.string(),
      amount: z.string(),
    }),
  ),
});
export type ReplayView = z.infer<typeof replayViewSchema>;

export const replayListSchema = z.object({
  sessions: z.array(
    z.object({
      id: z.string(),
      symbol: z.string(),
      timeframe: z.enum(REPLAY_TIMEFRAMES),
      start: z.string(),
      progress: z.number(),
      equity: z.number(),
      startingCash: z.string(),
      updatedAt: z.string(),
    }),
  ),
});
