/**
 * Calendar: daily P&L from equity snapshots, notes, and the day drawer. Real Postgres, sample
 * prices, fixed clock. Runs only when TEST_DATABASE_URL is set.
 */
import { addDays, calendarDayDetailSchema, calendarSchema, nyParts, nyTime } from "@trading/shared";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import type { createDb } from "../db/client.js";
import { equitySnapshots, paperAccounts, users } from "../db/schema.js";
import { openAccount, resetAccount } from "../engine/accounts.js";
import { SampleProvider } from "../market/sample.js";
import { MarketService } from "../market/service.js";
import { freshTestDb, TEST_DATABASE_URL } from "../test-db.js";
import { buildDays } from "./calendar.js";

// The HTTP test uses real time: onboarding stamps the account with the database clock.
const clock = () => new Date();
const TODAY = nyParts(new Date()).date;
const MONTH_START = `${TODAY.slice(0, 7)}-01`;

describe.skipIf(!TEST_DATABASE_URL)("calendar (Postgres)", () => {
  let database: ReturnType<typeof createDb>;
  let app: FastifyInstance;
  const links: string[] = [];

  async function signIn(email: string) {
    await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/magic-link",
      headers: { origin: "http://localhost:3000", "content-type": "application/json" },
      payload: { email, callbackURL: "/" },
    });
    const link = new URL(links.at(-1) ?? "");
    const res = await app.inject({ url: link.pathname + link.search });
    return ([] as string[])
      .concat(res.headers["set-cookie"] ?? [])
      .map((c) => c.split(";")[0])
      .join("; ");
  }

  beforeAll(async () => {
    database = await freshTestDb();
    app = await buildApp(
      loadConfig({
        NODE_ENV: "test",
        DATABASE_URL: TEST_DATABASE_URL,
        BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-1234",
      }),
      {
        db: database.db,
        market: new MarketService(new SampleProvider(clock), clock),
        intel: null,
        clock,
        mailer: { sendMagicLink: async (_to, url) => void links.push(url), send: async () => {} },
      },
    );
  });
  afterAll(async () => {
    await app?.close();
    await database?.close();
  });

  const snap = (accountId: string, date: string, hour: number, equity: number) => ({
    accountId,
    at: nyTime(date, hour),
    kind: hour >= 16 ? ("close" as const) : ("intraday" as const),
    equity: equity.toFixed(2),
    cash: "0",
  });

  it("computes daily P&L from the last snapshot of each day, across a reset", async () => {
    const db = database.db;
    await db.insert(users).values({ id: "cal-1", email: "cal1@example.test" });
    const first = await openAccount(db, "cal-1", 10_000);
    // backdate the account and its opening snapshot
    await db
      .update(paperAccounts)
      .set({ createdAt: nyTime("2026-11-09", 9) })
      .where(eq(paperAccounts.id, first.id));
    await db.delete(equitySnapshots).where(eq(equitySnapshots.accountId, first.id));
    await db.insert(equitySnapshots).values([
      snap(first.id, "2026-11-09", 9, 10_000),
      snap(first.id, "2026-11-09", 11, 10_050),
      snap(first.id, "2026-11-09", 16, 10_100), // +100
      snap(first.id, "2026-11-10", 16, 10_050), // -50
      snap(first.id, "2026-11-11", 12, 10_200),
      snap(first.id, "2026-11-11", 16, 10_150), // +100 (last of day counts)
    ]);
    // reset on the 12th with $5,000: the old account had a -150 day before it closed
    await db.insert(equitySnapshots).values(snap(first.id, "2026-11-12", 11, 10_000));
    const second = await resetAccount(db, "cal-1", 5_000);
    await db.delete(equitySnapshots).where(eq(equitySnapshots.accountId, second.id));
    await db.insert(equitySnapshots).values([
      snap(second.id, "2026-11-12", 13, 5_000),
      snap(second.id, "2026-11-12", 16, 5_020), // +20 on the new account
      snap(second.id, "2026-11-13", 16, 4_920), // -100
    ]);

    const days = await buildDays(db, "cal-1", "2026-11-01", "2026-11-30", "2026-11-18", 4_950);
    expect(days.map((d) => [d.date, d.pnl, d.endEquity])).toEqual([
      ["2026-11-09", 100, 10_100],
      ["2026-11-10", -50, 10_050],
      ["2026-11-11", 100, 10_150],
      ["2026-11-12", -130, 5_020],
      ["2026-11-13", -100, 4_920],
      ["2026-11-18", 30, 4_950], // live value for today
    ]);
    expect(days[0]?.pnlPct).toBeCloseTo(0.01);
    expect(days.at(-1)?.live).toBe(true);

    // Only the requested range, but P&L still uses the day before it.
    const one = await buildDays(db, "cal-1", "2026-11-10", "2026-11-10", "2026-11-18", null);
    expect(one).toEqual([
      expect.objectContaining({ date: "2026-11-10", startEquity: 10_100, pnl: -50 }),
    ]);
  });

  it("serves the calendar, notes and the day drawer over HTTP", async () => {
    const cookie = await signIn("calhttp@example.test");
    const onboard = await app.inject({
      method: "POST",
      url: "/api/me/onboarding",
      headers: { cookie },
      payload: { startingBalance: 25_000 },
    });
    expect(onboard.statusCode).toBeLessThan(300);

    const note = await app.inject({
      method: "POST",
      url: "/api/me/notes",
      headers: { cookie },
      payload: { date: TODAY, symbol: "aapl", body: "Waiting for a pullback" },
    });
    expect(note.statusCode).toBe(201);
    expect(note.json()).toMatchObject({ symbol: "AAPL", date: TODAY });

    const res = await app.inject({
      url: `/api/me/calendar?from=${MONTH_START}&to=${addDays(TODAY, 1)}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const cal = calendarSchema.parse(res.json());
    expect(cal.notes).toHaveLength(1);
    expect(cal.days.at(-1)).toMatchObject({ date: TODAY, live: true });
    expect(cal.cash.some((c) => c.kind === "deposit")).toBe(true);
    expect(cal.warnings.join()).toMatch(/market-intel/);

    const detail = calendarDayDetailSchema.parse(
      (await app.inject({ url: `/api/me/calendar/day/${TODAY}`, headers: { cookie } })).json(),
    );
    expect(detail.points.length).toBeGreaterThanOrEqual(1);

    expect(
      (
        await app.inject({
          url: "/api/me/calendar?from=2026-11-30&to=2026-11-01",
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          url: "/api/me/calendar?from=2024-01-01&to=2026-11-01",
          headers: { cookie },
        })
      ).statusCode,
    ).toBe(400);

    const other = await signIn("calother@example.test");
    const id = note.json().id as string;
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/me/notes/${id}`,
          headers: { cookie: other },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: "DELETE", url: `/api/me/notes/${id}`, headers: { cookie } }))
        .statusCode,
    ).toBe(204);
  });
});
