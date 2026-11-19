import { z } from "zod";
import { sessionHours } from "./holidays";
import { nyParts } from "./time";

export const MARKET_SESSIONS = ["pre", "open", "post", "closed"] as const;

export const marketStatusSchema = z.object({
  session: z.enum(MARKET_SESSIONS),
  /** ISO timestamp of the next session change (open or close), if known. */
  nextChange: z.string().nullable(),
  /** False while the API runs without market-data credentials. */
  live: z.boolean(),
});

export type MarketStatus = z.infer<typeof marketStatusSchema>;
export type MarketSession = (typeof MARKET_SESSIONS)[number];

export const healthSchema = z.object({
  status: z.literal("ok"),
  version: z.string(),
  uptimeSeconds: z.number(),
  dependencies: z.record(z.string(), z.enum(["ok", "unconfigured", "down"])),
});

export type Health = z.infer<typeof healthSchema>;

/**
 * Fallback US equity session calculator (America/New_York, NYSE holidays and 13:00 early closes
 * included). Used when no live market clock is available.
 */
export function approximateUsSession(now: Date = new Date()): MarketSession {
  const p = nyParts(now);
  const hours = sessionHours(p.date);
  if (!hours) return "closed";
  const minutes = p.hour * 60 + p.minute;
  const at = (t: { hour: number; minute: number }) => t.hour * 60 + t.minute;
  if (minutes >= 4 * 60 && minutes < at(hours.open)) return "pre";
  if (minutes >= at(hours.open) && minutes < at(hours.close)) return "open";
  if (minutes >= at(hours.close) && minutes < at(hours.postEnd)) return "post";
  return "closed";
}
