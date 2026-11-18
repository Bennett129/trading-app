import { healthSchema, marketStatusSchema } from "@trading/shared";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { magicLinkEmail } from "./notify/email.js";

describe("api", () => {
  it("serves /health with dependency status", async () => {
    const app = await buildApp(loadConfig({ NODE_ENV: "test", REDIS_URL: "redis://x" }));
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    const body = healthSchema.parse(res.json());
    expect(body.dependencies).toMatchObject({ redis: "ok", postgres: "unconfigured" });
  });

  it("serves /api/market/status", async () => {
    const app = await buildApp(loadConfig({ NODE_ENV: "test" }));
    const res = await app.inject({ method: "GET", url: "/api/market/status" });
    expect(marketStatusSchema.parse(res.json()).live).toBe(false);
  });

  it("rejects invalid configuration", () => {
    expect(() => loadConfig({ API_PORT: "-1" })).toThrow(/API_PORT/);
  });
});

describe("config", () => {
  it("requires an auth secret when a database is configured", () => {
    expect(() => loadConfig({ DATABASE_URL: "postgres://x" })).toThrow(/BETTER_AUTH_SECRET/);
  });

  it("treats empty values as unset", () => {
    expect(loadConfig({ DATABASE_URL: "", RESEND_API_KEY: "" }).DATABASE_URL).toBeUndefined();
  });
});

describe("magic link email", () => {
  it("escapes the link in HTML", () => {
    const mail = magicLinkEmail('https://x.test/verify?token=a&b="c"');
    expect(mail.html).toContain("token=a&#38;b=&#34;c&#34;");
    expect(mail.text).toContain('token=a&b="c"');
  });
});
