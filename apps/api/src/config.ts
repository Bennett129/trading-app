import { z } from "zod";

/**
 * All env vars are validated once at startup. Integration settings are optional, so the API boots
 * without them and reports them as "unconfigured" on /health. Auth and /api/me need DATABASE_URL.
 */
const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_HOST: z.string().default("127.0.0.1"),
  API_PORT: z.coerce.number().int().positive().default(4000),
  /** Public origin of the web app. The browser only talks to it; it proxies /api/* to us. */
  WEB_ORIGIN: z.string().url().default("http://localhost:3000"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),

  /** App traffic. On Neon, the pooled (-pooler) connection string. */
  DATABASE_URL: z.string().optional(),
  /** Direct (unpooled) connection for migrations; falls back to DATABASE_URL. */
  DATABASE_URL_UNPOOLED: z.string().optional(),
  /** Signs session cookies. Required whenever DATABASE_URL is set (auth is enabled). */
  BETTER_AUTH_SECRET: z.string().min(32, "must be at least 32 characters").optional(),
  /** Without a key, magic links are printed to the API log (development only). */
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().default("Papertrade <onboarding@resend.dev>"),

  REDIS_URL: z.string().optional(),
  ALPACA_KEY_ID: z.string().optional(),
  ALPACA_SECRET_KEY: z.string().optional(),
  /** "iex" is free; "sip" (all US exchanges) needs a paid Alpaca data plan. */
  ALPACA_FEED: z.enum(["iex", "sip"]).default("iex"),
  /**
   * Encrypts users' own Alpaca keys at rest (AES-256-GCM). Without it, "bring your own key" is
   * switched off. Changing it makes stored keys unreadable (users re-enter them).
   */
  DATA_KEY_SECRET: z.string().min(32, "must be at least 32 characters").optional(),
  MARKET_INTEL_URL: z.string().url().optional(),
  /**
   * Web push (VAPID). Generate once with `npx web-push generate-vapid-keys`; without them push is
   * switched off. Changing the keys invalidates every browser subscription.
   */
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  /** Contact for the push services: a mailto: address or an https: URL. */
  VAPID_SUBJECT: z
    .string()
    .regex(/^(mailto:|https:\/\/)/, "must start with mailto: or https://")
    .optional(),
  MARKET_INTEL_API_KEY: z.string().optional(),
});

export type Config = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Trim (Windows editors can leave a carriage return on .env lines); empty values are unset.
  const cleaned = Object.fromEntries(
    Object.entries(env)
      .map(([k, v]) => [k, v?.trim()] as const)
      .filter(([, v]) => v !== "" && v !== undefined),
  );
  // Hosting platforms (Railway, Fly, Render…) assign the port in PORT and need us on all
  // interfaces; an explicit API_PORT / API_HOST still wins.
  if (cleaned.PORT) {
    cleaned.API_PORT ??= cleaned.PORT;
    cleaned.API_HOST ??= "0.0.0.0";
  }

  const parsed = envSchema.safeParse(cleaned);
  const issues = parsed.success
    ? []
    : parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`);

  if (parsed.success) {
    const c = parsed.data;
    if (c.DATABASE_URL && !c.BETTER_AUTH_SECRET) {
      issues.push("  BETTER_AUTH_SECRET: required when DATABASE_URL is set");
    }
    const vapid = [c.VAPID_PUBLIC_KEY, c.VAPID_PRIVATE_KEY, c.VAPID_SUBJECT].filter(Boolean).length;
    if (vapid !== 0 && vapid !== 3) {
      issues.push(
        "  VAPID_*: set all of VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT, or none",
      );
    }
    if (c.NODE_ENV === "production" && c.DATABASE_URL && !c.RESEND_API_KEY) {
      issues.push("  RESEND_API_KEY: required in production");
    }
    if (c.NODE_ENV === "production" && !c.WEB_ORIGIN.startsWith("https://")) {
      issues.push("  WEB_ORIGIN: must be the https:// address of the web app in production");
    }
    if (c.NODE_ENV === "production" && c.EMAIL_FROM.includes("@resend.dev")) {
      issues.push(
        "  EMAIL_FROM: Resend's test sender only delivers to your own address; use your verified domain",
      );
    }
  }
  if (!parsed.success || issues.length) {
    throw new Error(`Invalid environment configuration:\n${issues.join("\n")}`);
  }
  return parsed.data;
}
