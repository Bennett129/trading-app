/**
 * Bring-your-own Alpaca key: encryption at rest, validation, and per-user market data. Uses a fake
 * Alpaca endpoint and made-up test keys. Postgres part runs only when TEST_DATABASE_URL is set.
 */
import { nyTime } from "@trading/shared";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import type { createDb } from "../db/client.js";
import { userDataKeys } from "../db/schema.js";
import { freshTestDb, TEST_DATABASE_URL } from "../test-db.js";
import { SampleProvider } from "./sample.js";
import { MarketService } from "./service.js";
import { KeyBox } from "./user-keys.js";

const GOOD_ID = "TESTKEYID00000000001";
const GOOD_SECRET = "testsecret0000000000000000000000000000001";

describe("KeyBox", () => {
  it("round-trips, uses a fresh IV each time and rejects tampering or the wrong secret", () => {
    const box = new KeyBox("a".repeat(32));
    const a = box.seal("hello");
    const b = box.seal("hello");
    expect(a).not.toBe(b);
    expect(a).not.toContain("hello");
    expect(box.open(a)).toBe("hello");
    const tampered = `${a.slice(0, -2)}${a.endsWith("A") ? "B" : "A"}${a.slice(-1)}`;
    expect(() => box.open(tampered)).toThrow();
    expect(() => new KeyBox("b".repeat(32)).open(a)).toThrow();
  });
});

describe.skipIf(!TEST_DATABASE_URL)("bring your own key (Postgres)", () => {
  const clock = () => nyTime("2026-11-18", 11);
  let database: ReturnType<typeof createDb>;
  let app: FastifyInstance;
  const links: string[] = [];
  const seenKeys: string[] = [];

  const fakeAlpaca = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = new Headers(init?.headers).get("APCA-API-KEY-ID") ?? "";
    seenKeys.push(key);
    if (key !== GOOD_ID) return new Response("forbidden", { status: 403 });
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (url.pathname === "/v2/clock") {
      return json({
        is_open: true,
        next_open: "2026-11-19T14:30:00Z",
        next_close: "2026-11-18T21:00:00Z",
      });
    }
    if (url.pathname === "/v2/calendar") return json([]);
    if (url.pathname === "/v2/stocks/snapshots") {
      return json({
        SPY: { latestTrade: { t: "2026-11-18T16:00:00Z", p: 123.45 }, prevDailyBar: { c: 120 } },
      });
    }
    return json({});
  }) as typeof fetch;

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
        DATA_KEY_SECRET: "test-data-key-secret-0000000000000000",
      }),
      {
        db: database.db,
        market: new MarketService(new SampleProvider(clock), clock),
        intel: null,
        clock,
        alpacaFetch: fakeAlpaca,
        mailer: { sendMagicLink: async (_to, url) => void links.push(url), send: async () => {} },
      },
    );
  });
  afterAll(async () => {
    await app?.close();
    await database?.close();
  });

  it("validates, stores encrypted, serves the user's data and removes the key", async () => {
    const cookie = await signIn("byok@example.test");
    const status = async () =>
      (await app.inject({ url: "/api/me/data-key", headers: { cookie } })).json();
    expect(await status()).toMatchObject({ enabled: true, connected: false });

    const bad = await app.inject({
      method: "PUT",
      url: "/api/me/data-key",
      headers: { cookie },
      payload: { keyId: "TESTKEYID00000000099", secretKey: GOOD_SECRET },
    });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().message).toMatch(/rejected/);

    const ok = await app.inject({
      method: "PUT",
      url: "/api/me/data-key",
      headers: { cookie },
      payload: { keyId: GOOD_ID, secretKey: GOOD_SECRET },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ connected: true, hint: "0001", feed: "iex", status: "ok" });
    expect(JSON.stringify(ok.json())).not.toContain(GOOD_SECRET);

    // Stored encrypted: neither the ID nor the secret appears in the row.
    const [row] = await database.db.select().from(userDataKeys);
    expect(row?.encrypted).not.toContain(GOOD_SECRET);
    expect(row?.encrypted).not.toContain(GOOD_ID);

    // This user's quotes now come from their own key.
    const snap = await app.inject({
      url: "/api/market/snapshots?symbols=SPY",
      headers: { cookie },
    });
    expect(snap.json().snapshots.SPY.price).toBe(123.45);
    // Another user still gets the shared (sample) data.
    const other = await signIn("shared@example.test");
    const shared = await app.inject({
      url: "/api/market/snapshots?symbols=SPY",
      headers: { cookie: other },
    });
    expect(shared.json().snapshots.SPY.price).not.toBe(123.45);

    const del = await app.inject({
      method: "DELETE",
      url: "/api/me/data-key",
      headers: { cookie },
    });
    expect(del.statusCode).toBe(204);
    expect(await status()).toMatchObject({ connected: false });
    const after = await app.inject({
      url: "/api/market/snapshots?symbols=SPY",
      headers: { cookie },
    });
    expect(after.json().snapshots.SPY.price).not.toBe(123.45);
    expect(seenKeys).toContain(GOOD_ID);
  });
});
