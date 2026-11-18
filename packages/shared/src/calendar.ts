import { z } from "zod";
import { chartEventSchema } from "./intel";

const ymd = z.iso.date();

export const calendarQuerySchema = z
  .object({ from: ymd, to: ymd })
  .refine((q) => q.from <= q.to, { message: "from must be on or before to" })
  .refine((q) => Date.parse(q.to) - Date.parse(q.from) <= 400 * 86_400_000, {
    message: "range is limited to about a year",
  });

/** One trading day of the user's paper account(s). */
export const calendarDaySchema = z.object({
  date: z.string(),
  startEquity: z.number(),
  endEquity: z.number(),
  pnl: z.number(),
  pnlPct: z.number().nullable(),
  /** True for today while the market is still moving. */
  live: z.boolean(),
});
export type CalendarDay = z.infer<typeof calendarDaySchema>;

export const calendarFillSchema = z.object({
  id: z.string(),
  date: z.string(),
  at: z.string(),
  symbol: z.string(),
  side: z.enum(["buy", "sell"]),
  qty: z.string(),
  price: z.string(),
  amount: z.string(),
});
export type CalendarFill = z.infer<typeof calendarFillSchema>;

export const calendarCashSchema = z.object({
  date: z.string(),
  kind: z.enum(["dividend", "split_adjust", "deposit", "reset"]),
  amount: z.string(),
  note: z.string().nullable(),
});

export const noteSchema = z.object({
  id: z.string(),
  date: z.string(),
  symbol: z.string().nullable(),
  body: z.string(),
  createdAt: z.string(),
});
export type Note = z.infer<typeof noteSchema>;

export const createNoteSchema = z.object({
  date: ymd,
  symbol: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z][A-Z0-9.]{0,9}$/)
    .nullable()
    .optional(),
  body: z.string().trim().min(1).max(2000),
});
export type CreateNote = z.infer<typeof createNoteSchema>;

export const calendarNotificationSchema = z.object({
  date: z.string(),
  kind: z.enum(["alert", "fill", "order", "account"]),
  title: z.string(),
  body: z.string(),
  link: z.string().nullable(),
});

export const calendarSchema = z.object({
  from: z.string(),
  to: z.string(),
  days: z.array(calendarDaySchema),
  fills: z.array(calendarFillSchema),
  cash: z.array(calendarCashSchema),
  notifications: z.array(calendarNotificationSchema),
  notes: z.array(noteSchema),
  /** Earnings, dividends and splits for holdings and watchlists (market-intel). */
  events: z.array(chartEventSchema.extend({ symbol: z.string() })),
  warnings: z.array(z.string()),
});
export type Calendar = z.infer<typeof calendarSchema>;

export const calendarDayDetailSchema = z.object({
  date: z.string(),
  points: z.array(z.object({ t: z.number().int(), equity: z.number() })),
});
