/**
 * End-to-end auth + onboarding against a real Postgres. Runs only when TEST_DATABASE_URL is set
 * (it wipes that database's tables), e.g.
 *   TEST_DATABASE_URL=postgres://trading:trading@localhost:5432/trading_test pnpm test
 */

import { fileURLToPath } from "node:url";
import { meSchema, paperAccountSchema } from "@trading/shared";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createDb } from "./db/client.js";
import { ledgerEntries, paperAccounts } from "./db/schema.js";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("auth and onboarding (Postgres)", () => {
  const sent: { to: string; url: string }[] = [];
  let app: FastifyInstance;
  let database: ReturnType<typeof createDb>;
  let cookie = "";

  beforeAll(async () => {
    database = createDb(url as string);
    await database.db.execute(sql`drop schema if exists public cascade; create schema public;`);
    await database.db.execute(sql`drop schema if exists drizzle cascade;`);
    await migrate(database.db, {
      migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)),
    });
    const config = loadConfig({
      NODE_ENV: "test",
      DATABASE_URL: url,
      BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-1234",
    });
    app = await buildApp(config, {
      db: database.db,
      mailer: {
        sendMagicLink: async (to, link) => void sent.push({ to, url: link }),
        send: async () => {},
      },
    });
  });

  afterAll(async () => {
    await app?.close();
    await database?.close();
  });

  const origin = { origin: "http://localhost:3000" };

  it("rejects /api/me without a session", async () => {
    const res = await app.inject({ method: "GET", url: "/api/me" });
    expect(res.statusCode).toBe(401);
  });

  it("emails a magic link and signs in with it", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/magic-link",
      headers: { ...origin, "content-type": "application/json" },
      payload: { email: "trader@example.com", callbackURL: "/", newUserCallbackURL: "/onboarding" },
    });
    expect(res.statusCode).toBe(200);
    expect(sent).toHaveLength(1);
    const link = new URL(sent[0]?.url ?? "");
    expect(link.origin).toBe("http://localhost:3000");
    expect(link.pathname).toBe("/api/auth/magic-link/verify");

    const verify = await app.inject({ method: "GET", url: link.pathname + link.search });
    expect(verify.statusCode).toBe(302);
    expect(verify.headers.location).toContain("/onboarding");
    const setCookie = ([] as string[]).concat(verify.headers["set-cookie"] ?? []);
    cookie = setCookie.map((c) => c.split(";")[0]).join("; ");
    expect(cookie).toContain("session_token");

    // Tokens are single-use.
    const again = await app.inject({ method: "GET", url: link.pathname + link.search });
    expect(again.headers.location).toContain("error=");
  });

  it("reports no account before onboarding", async () => {
    const res = await app.inject({ method: "GET", url: "/api/me", headers: { cookie } });
    const me = meSchema.parse(res.json());
    expect(me.user.email).toBe("trader@example.com");
    expect(me.account).toBeNull();
  });

  it("validates the starting balance", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/me/onboarding",
      headers: { cookie },
      payload: { startingBalance: 5 },
    });
    expect(res.statusCode).toBe(400);
  });

  it("opens the account once", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/me/onboarding",
      headers: { cookie },
      payload: { startingBalance: 25_000.5 },
    });
    expect(res.statusCode).toBe(201);
    const account = paperAccountSchema.parse(res.json());
    expect(account).toMatchObject({ startingBalance: "25000.50", cash: "25000.50" });

    const dup = await app.inject({
      method: "POST",
      url: "/api/me/onboarding",
      headers: { cookie },
      payload: { startingBalance: 1_000 },
    });
    expect(dup.statusCode).toBe(409);
  });

  it("resets by archiving and keeps cash equal to the ledger", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/me/account/reset",
      headers: { cookie },
      payload: { startingBalance: 100_000 },
    });
    expect(res.statusCode).toBe(200);
    const fresh = paperAccountSchema.parse(res.json());
    expect(fresh.cash).toBe("100000.00");

    const accounts = await database.db.select().from(paperAccounts);
    expect(accounts.map((a) => a.status).sort()).toEqual(["active", "archived"]);

    for (const a of accounts) {
      const [row] = await database.db
        .select({ total: sql<string>`sum(${ledgerEntries.amount})` })
        .from(ledgerEntries)
        .where(eq(ledgerEntries.accountId, a.id));
      expect(row?.total).toBe(a.cash);
    }
  });

  it("signs out", async () => {
    const out = await app.inject({
      method: "POST",
      url: "/api/auth/sign-out",
      headers: { ...origin, cookie, "content-type": "application/json" },
      payload: {},
    });
    expect(out.statusCode).toBe(200);
    const me = await app.inject({ method: "GET", url: "/api/me", headers: { cookie } });
    expect(me.statusCode).toBe(401);
  });
});
