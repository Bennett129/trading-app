/**
 * Web push: subscription management, the endpoint allow-list, and the background sender. A fake
 * sender stands in for the browser push services, so nothing leaves the machine.
 */
import { isPushServiceUrl, nyTime, type PushPayload } from "@trading/shared";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import type { createDb } from "../db/client.js";
import { notifications, pushSubscriptions, users } from "../db/schema.js";
import { SampleProvider } from "../market/sample.js";
import { MarketService } from "../market/service.js";
import { freshTestDb, TEST_DATABASE_URL } from "../test-db.js";
import { notify } from "./notifications.js";
import type { PushSender, PushService } from "./push.js";

describe("push endpoint allow-list", () => {
  it("accepts the browser push services only", () => {
    expect(isPushServiceUrl("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(isPushServiceUrl("https://updates.push.services.mozilla.com/wpush/v2/x")).toBe(true);
    expect(isPushServiceUrl("https://web.push.apple.com/QAbc")).toBe(true);
    expect(isPushServiceUrl("https://db5p.notify.windows.com/w/?token=x")).toBe(true);
    expect(isPushServiceUrl("http://fcm.googleapis.com/fcm/send/abc")).toBe(false);
    expect(isPushServiceUrl("https://fcm.googleapis.com.evil.test/x")).toBe(false);
    expect(isPushServiceUrl("https://127.0.0.1/x")).toBe(false);
    expect(isPushServiceUrl("not a url")).toBe(false);
  });
});

describe.skipIf(!TEST_DATABASE_URL)("web push (Postgres)", () => {
  const clock = () => nyTime("2026-11-18", 11);
  let database: ReturnType<typeof createDb>;
  let app: FastifyInstance;
  const links: string[] = [];
  const sent: { endpoint: string; payload: PushPayload }[] = [];
  /** Endpoints the fake push service reports as gone (410). */
  const gone = new Set<string>();

  const fakeSender: PushSender = async (target, payload) => {
    if (gone.has(target.endpoint)) {
      throw Object.assign(new Error("Gone"), { statusCode: 410 });
    }
    sent.push({ endpoint: target.endpoint, payload: JSON.parse(payload) });
    return { statusCode: 201 };
  };

  const sub = (n: number) => ({
    endpoint: `https://fcm.googleapis.com/fcm/send/device-${n}-0123456789abcdefghij`,
    keys: {
      p256dh: `BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U${n}`,
      auth: `tBHItJI5svbpez7KI4CCXg${n}`,
    },
    label: `Chrome on Windows ${n}`,
  });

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
        VAPID_PUBLIC_KEY: "test-public-key",
        VAPID_PRIVATE_KEY: "test-private-key",
        VAPID_SUBJECT: "mailto:push-test@example.test",
      }),
      {
        db: database.db,
        market: new MarketService(new SampleProvider(clock), clock),
        intel: null,
        clock,
        pushSender: fakeSender,
        mailer: { sendMagicLink: async (_to, url) => void links.push(url), send: async () => {} },
      },
    );
  });
  afterAll(async () => {
    await app?.close();
    await database?.close();
  });

  it("subscribes devices, pushes new notifications and drops dead subscriptions", async () => {
    const push = (app as unknown as { push: PushService }).push;
    const cookie = await signIn("push@example.test");
    const [user] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "push@example.test"));
    const userId = user?.id ?? "";

    const cfg = await app.inject({ url: "/api/push/config", headers: { cookie } });
    expect(cfg.json()).toEqual({ enabled: true, publicKey: "test-public-key" });

    // Arbitrary endpoints are refused (the server would otherwise POST wherever it's told).
    const bad = await app.inject({
      method: "POST",
      url: "/api/me/push/devices",
      headers: { cookie },
      payload: { ...sub(1), endpoint: "https://attacker.example.test/collect" },
    });
    expect(bad.statusCode).toBe(400);

    for (const n of [1, 2]) {
      const ok = await app.inject({
        method: "POST",
        url: "/api/me/push/devices",
        headers: { cookie },
        payload: sub(n),
      });
      expect(ok.statusCode).toBe(201);
    }
    const list = (await app.inject({ url: "/api/me/push/devices", headers: { cookie } })).json();
    expect(list.devices).toHaveLength(2);
    expect(JSON.stringify(list)).not.toContain("p256dh");

    // An old notification (outside the push window) is marked handled but not pushed.
    await notify(database.db, {
      userId,
      kind: "alert",
      title: "Old",
      body: "stale",
      createdAt: new Date(clock().getTime() - 60 * 60 * 1000),
    });
    await notify(database.db, {
      userId,
      kind: "fill",
      title: "Bought 10 AAPL",
      body: "Filled at $190.00",
      link: "/stocks/AAPL",
      createdAt: clock(),
    });
    expect(await push.flush()).toBe(2); // one notification × two devices
    expect(sent.map((s) => s.payload.title)).toEqual(["Bought 10 AAPL", "Bought 10 AAPL"]);
    expect(sent[0]?.payload).toMatchObject({ url: "/stocks/AAPL", kind: "fill" });
    // Nothing left to send; every row is marked.
    expect(await push.flush()).toBe(0);
    const pending = await database.db.select().from(notifications);
    expect(pending.every((n) => n.pushedAt !== null)).toBe(true);

    // The push service says device 2 is gone → it is removed.
    gone.add(sub(2).endpoint);
    sent.length = 0;
    const test = await app.inject({
      method: "POST",
      url: "/api/me/push/test",
      headers: { cookie },
    });
    expect(test.json()).toEqual({ sent: 1 });
    const left = await database.db.select().from(pushSubscriptions);
    expect(left.map((s) => s.endpoint)).toEqual([sub(1).endpoint]);

    // Turning off this browser removes it.
    const off = await app.inject({
      method: "POST",
      url: "/api/me/push/devices/remove",
      headers: { cookie },
      payload: { endpoint: sub(1).endpoint },
    });
    expect(off.statusCode).toBe(204);
    expect(await database.db.select().from(pushSubscriptions)).toHaveLength(0);
  });

  // Not push-specific: this suite has a signed-in app handy for route-validation checks.
  it("answers malformed order ids with 400, not a server error", async () => {
    const cookie = await signIn("bad-id@example.test");
    const res = await app.inject({
      method: "DELETE",
      url: "/api/me/orders/not-a-uuid",
      headers: { cookie },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("invalid_request");
  });

  it("never lets one user remove another user's device", async () => {
    const a = await signIn("push-a@example.test");
    const b = await signIn("push-b@example.test");
    await app.inject({
      method: "POST",
      url: "/api/me/push/devices",
      headers: { cookie: a },
      payload: sub(7),
    });
    const [row] = await database.db.select().from(pushSubscriptions);
    const del = await app.inject({
      method: "DELETE",
      url: `/api/me/push/devices/${row?.id}`,
      headers: { cookie: b },
    });
    expect(del.statusCode).toBe(204);
    expect(await database.db.select().from(pushSubscriptions)).toHaveLength(1);
  });
});
