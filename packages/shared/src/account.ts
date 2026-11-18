import { z } from "zod";

/** Starting-balance bounds for a paper account, in USD. */
export const MIN_STARTING_BALANCE = 1_000;
export const MAX_STARTING_BALANCE = 10_000_000;
export const BALANCE_PRESETS = [1_000, 10_000, 100_000, 1_000_000] as const;

export const startingBalanceSchema = z
  .number()
  .finite()
  .min(MIN_STARTING_BALANCE, `Minimum is $${MIN_STARTING_BALANCE.toLocaleString("en-US")}`)
  .max(MAX_STARTING_BALANCE, `Maximum is $${MAX_STARTING_BALANCE.toLocaleString("en-US")}`)
  .refine((n) => Math.round(n * 100) === n * 100, "Use at most two decimal places");

export const onboardingRequestSchema = z.object({ startingBalance: startingBalanceSchema });
export type OnboardingRequest = z.infer<typeof onboardingRequestSchema>;

/**
 * Money is sent as decimal strings ("10000.00") so no value ever passes through a float on the
 * server. The UI converts to numbers only for display.
 */
const money = z.string().regex(/^-?\d+(\.\d+)?$/);

export const paperAccountSchema = z.object({
  id: z.string(),
  status: z.enum(["active", "archived"]),
  startingBalance: money,
  cash: money,
  createdAt: z.string(),
  archivedAt: z.string().nullable(),
});
export type PaperAccount = z.infer<typeof paperAccountSchema>;

export const meSchema = z.object({
  user: z.object({ id: z.string(), email: z.string(), name: z.string() }),
  /** Null until onboarding picks a starting balance. */
  account: paperAccountSchema.nullable(),
});
export type Me = z.infer<typeof meSchema>;

export const formatUsd = (value: number | string, opts: Intl.NumberFormatOptions = {}) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", ...opts }).format(
    Number(value),
  );
