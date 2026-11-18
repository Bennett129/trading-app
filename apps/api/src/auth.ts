import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { magicLink } from "better-auth/plugins/magic-link";
import type { Config } from "./config.js";
import type { Db } from "./db/client.js";
import { authSchema } from "./db/schema.js";
import type { Mailer } from "./notify/email.js";

/** Auth routes live under /api/auth; the web app proxies /api/* here, so cookies are first-party. */
export const AUTH_BASE_PATH = "/api/auth";

export function createAuth(config: Config, db: Db, mailer: Mailer) {
  return betterAuth({
    appName: "Papertrade",
    baseURL: config.WEB_ORIGIN,
    basePath: AUTH_BASE_PATH,
    secret: config.BETTER_AUTH_SECRET,
    trustedOrigins: [config.WEB_ORIGIN],
    database: drizzleAdapter(db, { provider: "pg", schema: authSchema }),
    // Email-only sign-in: no passwords, no social providers.
    emailAndPassword: { enabled: false },
    session: {
      expiresIn: 60 * 60 * 24 * 30, // 30 days
      updateAge: 60 * 60 * 24, // refresh the expiry at most daily
    },
    advanced: { database: { generateId: () => crypto.randomUUID() } },
    telemetry: { enabled: false },
    plugins: [
      magicLink({
        expiresIn: 60 * 15,
        storeToken: "hashed",
        sendMagicLink: ({ email, url }) => mailer.sendMagicLink(email, url),
      }),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
