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

  it("uses a hosting platform's PORT and listens on all interfaces", () => {
    expect(loadConfig({ PORT: "8080" })).toMatchObject({ API_PORT: 8080, API_HOST: "0.0.0.0" });
    expect(loadConfig({ PORT: "8080", API_PORT: "4000" }).API_PORT).toBe(4000);
    expect(loadConfig({})).toMatchObject({ API_PORT: 4000, API_HOST: "127.0.0.1" });
  });

  it("refuses unsafe production settings", () => {
    const prod = {
      NODE_ENV: "production",
      DATABASE_URL: "postgres://x",
      BETTER_AUTH_SECRET: "x".repeat(32),
      RESEND_API_KEY: "re_test",
    };
    expect(() => loadConfig({ ...prod, WEB_ORIGIN: "http://example.test" })).toThrow(/WEB_ORIGIN/);
    expect(() =>
      loadConfig({
        ...prod,
        WEB_ORIGIN: "https://example.test",
        EMAIL_FROM: "Papertrade <onboarding@resend.dev>",
      }),
    ).toThrow(/EMAIL_FROM/);
    expect(
      loadConfig({ ...prod, WEB_ORIGIN: "https://example.test", EMAIL_FROM: "a <a@example.test>" })
        .NODE_ENV,
    ).toBe("production");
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

describe("database URLs", () => {
  it("recognises Neon pooled endpoints", async () => {
    const { isPooledUrl } = await import("./db/client.js");
    expect(
      isPooledUrl("postgres://u:p@ep-cool-name-123-pooler.eu-central-1.aws.neon.tech/db"),
    ).toBe(true);
    expect(isPooledUrl("postgres://u:p@ep-cool-name-123.eu-central-1.aws.neon.tech/db")).toBe(
      false,
    );
    expect(isPooledUrl("postgres://trading:trading@localhost:5432/trading")).toBe(false);
  });
});
