/**
 * Watchlists, dashboard layout and market extras through the HTTP API (real Postgres, sample
 * prices). Runs only when TEST_DATABASE_URL is set.
 */
import {
  dashboardSchema,
  eventsFeedSchema,
  moversSchema,
  newsResponseSchema,
  nyTime,
  sparklinesResponseSchema,
  watchlistsResponseSchema,
} from "@trading/shared";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import type { createDb } from "../db/client.js";
import { SampleProvider } from "../market/sample.js";
import { MarketService } from "../market/service.js";
import { freshTestDb, TEST_DATABASE_URL } from "../test-db.js";

const NOW = nyTime("2026-11-18", 11);
const clock = () => NOW;

describe.skipIf(!TEST_DATABASE_URL)("dashboard and watchlists (Postgres)", () => {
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

  it("creates a starter watchlist and edits lists and symbols", async () => {
    const cookie = await signIn("lists@example.test");
    const get = async () =>
      watchlistsResponseSchema.parse(
        (await app.inject({ url: "/api/me/watchlists", headers: { cookie } })).json(),
      ).watchlists;

    const [starter] = await get();
    expect(starter?.symbols).toContain("AAPL");
    expect(await get()).toHaveLength(1); // not re-created

    const id = starter?.id as string;
    const add = (symbol: string) =>
      app.inject({
        method: "POST",
        url: `/api/me/watchlists/${id}/items`,
        headers: { cookie },
        payload: { symbol },
      });
    expect((await add("jpm")).statusCode).toBe(201);
    expect((await add("JPM")).statusCode).toBe(201); // idempotent
    expect((await add("NOPE1")).statusCode).toBe(422);
    expect((await add("bad symbol")).statusCode).toBe(400);
    expect((await get())[0]?.symbols.at(-1)).toBe("JPM");
    expect((await get())[0]?.symbols.filter((s) => s === "JPM")).toHaveLength(1);

    const del = await app.inject({
      method: "DELETE",
      url: `/api/me/watchlists/${id}/items/AAPL`,
      headers: { cookie },
    });
    expect(del.statusCode).toBe(204);
    expect((await get())[0]?.symbols).not.toContain("AAPL");

    const created = await app.inject({
      method: "POST",
      url: "/api/me/watchlists",
      headers: { cookie },
      payload: { name: "  Tech  " },
    });
    expect(created.statusCode).toBe(201);
    const newId = created.json().id as string;
    await app.inject({
      method: "PATCH",
      url: `/api/me/watchlists/${newId}`,
      headers: { cookie },
      payload: { name: "Semis" },
    });
    expect((await get()).map((l) => l.name)).toEqual(["Watchlist", "Semis"]);

    // Another user can't touch these lists.
    const other = await signIn("other@example.test");
    const steal = await app.inject({
      method: "DELETE",
      url: `/api/me/watchlists/${newId}`,
      headers: { cookie: other },
    });
    expect(steal.statusCode).toBe(404);
    const ok = await app.inject({
      method: "DELETE",
      url: `/api/me/watchlists/${newId}`,
      headers: { cookie },
    });
    expect(ok.statusCode).toBe(204);
    expect(await get()).toHaveLength(1);
  });

  it("saves and restores the dashboard layout", async () => {
    const cookie = await signIn("dash@example.test");
    const empty = await app.inject({ url: "/api/me/dashboard", headers: { cookie } });
    expect(empty.json()).toEqual({ dashboard: null });

    const dashboard = {
      widgets: [
        { id: "w-1", type: "watchlist", settings: { listId: null } },
        { id: "w-2", type: "movers", settings: {} },
      ],
      layouts: {
        lg: [
          { i: "w-1", x: 0, y: 0, w: 4, h: 8 },
          { i: "w-2", x: 4, y: 0, w: 4, h: 8 },
        ],
      },
    };
    const put = await app.inject({
      method: "PUT",
      url: "/api/me/dashboard",
      headers: { cookie },
      payload: dashboard,
    });
    expect(put.statusCode).toBe(200);
    const back = await app.inject({ url: "/api/me/dashboard", headers: { cookie } });
    expect(dashboardSchema.parse(back.json().dashboard)).toEqual(dashboard);

    const dup = await app.inject({
      method: "PUT",
      url: "/api/me/dashboard",
      headers: { cookie },
      payload: { ...dashboard, widgets: [dashboard.widgets[0], dashboard.widgets[0]] },
    });
    expect(dup.statusCode).toBe(400);
    const badType = await app.inject({
      method: "PUT",
      url: "/api/me/dashboard",
      headers: { cookie },
      payload: { widgets: [{ id: "x", type: "nope" }], layouts: {} },
    });
    expect(badType.statusCode).toBe(400);
  });

  it("serves movers, sparklines, news and an events feed", async () => {
    const cookie = await signIn("market@example.test");
    const movers = moversSchema.parse(
      (await app.inject({ url: "/api/market/movers", headers: { cookie } })).json(),
    );
    expect(movers.source).toBe("sample");
    expect(movers.gainers.length + movers.losers.length).toBeGreaterThan(0);
    for (const g of movers.gainers) expect(g.changePct).toBeGreaterThan(0);

    const sp = sparklinesResponseSchema.parse(
      (
        await app.inject({
          url: "/api/market/sparklines?symbols=AAPL,msft,bad$",
          headers: { cookie },
        })
      ).json(),
    );
    expect(Object.keys(sp.sparklines).sort()).toEqual(["AAPL", "MSFT"]);
    expect(sp.sparklines.AAPL?.length).toBeGreaterThan(5);
    expect(sp.sparklines.AAPL?.length).toBeLessThanOrEqual(41);

    const news = newsResponseSchema.parse(
      (await app.inject({ url: "/api/market/news?symbols=AAPL", headers: { cookie } })).json(),
    );
    expect(news.news).toEqual([]); // sample data has no headlines

    const feed = eventsFeedSchema.parse(
      (await app.inject({ url: "/api/me/events-feed", headers: { cookie } })).json(),
    );
    expect(feed.symbols).toContain("AAPL");
    expect(feed.warnings[0]).toMatch(/not configured/);

    expect((await app.inject({ url: "/api/market/movers" })).statusCode).toBe(401);
  });
});
