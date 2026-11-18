import { z } from "zod";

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
 * Fallback US equity session calculator (America/New_York, regular hours only, no holiday
 * calendar). Used until the Alpaca clock is wired in (phase 2).
 */
export function approximateUsSession(now: Date = new Date()): MarketSession {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const weekday = get("weekday");
  if (weekday === "Sat" || weekday === "Sun") return "closed";
  const minutes = Number(get("hour")) * 60 + Number(get("minute"));
  if (minutes >= 4 * 60 && minutes < 9 * 60 + 30) return "pre";
  if (minutes >= 9 * 60 + 30 && minutes < 16 * 60) return "open";
  if (minutes >= 16 * 60 && minutes < 20 * 60) return "post";
  return "closed";
}
