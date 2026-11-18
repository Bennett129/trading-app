import { healthSchema, marketStatusSchema } from "@trading/shared";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";

describe("api", () => {
  it("serves /health with dependency status", async () => {
    const app = await buildApp(loadConfig({ NODE_ENV: "test", REDIS_URL: "redis://x" }));
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    const body = healthSchema.parse(res.json());
    expect(body.dependencies).toMatchObject({ redis: "ok", postgres: "unconfigured" });
  });

  it("serves /market/status", async () => {
    const app = await buildApp(loadConfig({ NODE_ENV: "test" }));
    const res = await app.inject({ method: "GET", url: "/market/status" });
    expect(marketStatusSchema.parse(res.json()).live).toBe(false);
  });

  it("rejects invalid configuration", () => {
    expect(() => loadConfig({ API_PORT: "-1" })).toThrow(/API_PORT/);
  });
});
