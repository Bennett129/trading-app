import { z } from "zod";

export const ALERT_KINDS = ["price", "trendline"] as const;
/** Fire when the price goes above the line, or below it. */
export const ALERT_DIRECTIONS = ["above", "below"] as const;
/** touch: any trade reaches the line. close: a 1-minute bar closes beyond it (ignores spikes). */
export const ALERT_TRIGGERS = ["touch", "close"] as const;
export const ALERT_STATUSES = ["active", "triggered", "disabled", "expired"] as const;

export type AlertKind = (typeof ALERT_KINDS)[number];
export type AlertDirection = (typeof ALERT_DIRECTIONS)[number];
export type AlertTrigger = (typeof ALERT_TRIGGERS)[number];
export type AlertStatus = (typeof ALERT_STATUSES)[number];

const decimal = z.string().regex(/^\d+(\.\d+)?$/, "must be a positive decimal");
const price = decimal.refine((s) => Number(s) > 0, "must be greater than 0");

/** A trendline point: Unix seconds (UTC) and a price. */
export const anchorSchema = z.object({ t: z.number().int().positive(), price });
export type Anchor = z.infer<typeof anchorSchema>;

export const createAlertSchema = z
  .object({
    symbol: z.string().min(1).max(12),
    kind: z.enum(ALERT_KINDS).default("price"),
    /** Horizontal alerts. */
    price: price.optional(),
    /** Trendline alerts: exactly two points at different times. */
    anchors: z.array(anchorSchema).length(2).optional(),
    /** Omit to infer from the current price (a line above the price fires on "above"). */
    direction: z.enum(ALERT_DIRECTIONS).optional(),
    trigger: z.enum(ALERT_TRIGGERS).default("touch"),
    email: z.boolean().default(false),
    note: z.string().max(200).optional(),
    expiresAt: z.iso.datetime().optional(),
  })
  .superRefine((a, ctx) => {
    if (a.kind === "price" && !a.price) {
      ctx.addIssue({ code: "custom", path: ["price"], message: "Enter a price" });
    }
    if (a.kind === "trendline") {
      if (!a.anchors)
        ctx.addIssue({
          code: "custom",
          path: ["anchors"],
          message: "A trendline needs two points",
        });
      else if (a.anchors[0]?.t === a.anchors[1]?.t) {
        ctx.addIssue({
          code: "custom",
          path: ["anchors"],
          message: "Trendline points need different times",
        });
      }
    }
  });
export type CreateAlert = z.input<typeof createAlertSchema>;

export const updateAlertSchema = z.object({
  price: price.optional(),
  anchors: z.array(anchorSchema).length(2).optional(),
  direction: z.enum(ALERT_DIRECTIONS).optional(),
  trigger: z.enum(ALERT_TRIGGERS).optional(),
  email: z.boolean().optional(),
  note: z.string().max(200).nullable().optional(),
  /** "active" re-arms a triggered, disabled or expired alert; "disabled" pauses it. */
  status: z.enum(["active", "disabled"]).optional(),
  expiresAt: z.iso.datetime().nullable().optional(),
});
export type UpdateAlert = z.infer<typeof updateAlertSchema>;

export const alertSchema = z.object({
  id: z.string(),
  symbol: z.string(),
  kind: z.enum(ALERT_KINDS),
  price: decimal.nullable(),
  anchors: z.array(anchorSchema).nullable(),
  direction: z.enum(ALERT_DIRECTIONS),
  trigger: z.enum(ALERT_TRIGGERS),
  status: z.enum(ALERT_STATUSES),
  email: z.boolean(),
  note: z.string().nullable(),
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
  triggeredAt: z.string().nullable(),
  triggeredPrice: decimal.nullable(),
});
export type Alert = z.infer<typeof alertSchema>;
export const alertsResponseSchema = z.object({ alerts: z.array(alertSchema) });

/**
 * The line's value at time `t` (Unix seconds). Horizontal alerts are constant; trendlines are
 * extended through their two anchors in real (calendar) time. Shared so the chart draws exactly
 * the line the server checks.
 */
export function lineValueAt(
  a: { kind: AlertKind; price: string | null; anchors: Anchor[] | null },
  t: number,
): number | null {
  if (a.kind === "price") return a.price == null ? null : Number(a.price);
  const [p, q] = a.anchors ?? [];
  if (!p || !q || p.t === q.t) return null;
  const slope = (Number(q.price) - Number(p.price)) / (q.t - p.t);
  return Number(p.price) + slope * (t - p.t);
}

export const NOTIFICATION_KINDS = ["alert", "fill", "order", "account"] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export const notificationSchema = z.object({
  id: z.string(),
  kind: z.enum(NOTIFICATION_KINDS),
  title: z.string(),
  body: z.string(),
  /** In-app path to open, e.g. /stocks/AAPL. */
  link: z.string().nullable(),
  createdAt: z.string(),
  readAt: z.string().nullable(),
});
export type Notification = z.infer<typeof notificationSchema>;
export const notificationsResponseSchema = z.object({
  notifications: z.array(notificationSchema),
  unread: z.number().int(),
});

export const amendOrderSchema = z
  .object({ limitPrice: price.optional(), stopPrice: price.optional() })
  .refine((a) => a.limitPrice || a.stopPrice, "Give a new limit or stop price");
export type AmendOrder = z.infer<typeof amendOrderSchema>;
