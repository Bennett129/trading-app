import { describe, expect, it } from "vitest";
import { formatUsd, meSchema, startingBalanceSchema } from "./account";

describe("startingBalanceSchema", () => {
  it.each([1_000, 10_000, 25_000.5, 1_234.56, 10_000_000])("accepts %d", (n) => {
    expect(startingBalanceSchema.safeParse(n).success).toBe(true);
  });

  it.each([999.99, 10_000_000.01, 1_000.001, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects %d",
    (n) => {
      expect(startingBalanceSchema.safeParse(n).success).toBe(false);
    },
  );
});

describe("meSchema", () => {
  it("allows a user who has not onboarded yet", () => {
    const me = meSchema.parse({ user: { id: "u", email: "a@b.c", name: "" }, account: null });
    expect(me.account).toBeNull();
  });

  it("rejects money sent as numbers", () => {
    const account = {
      id: "a",
      status: "active",
      startingBalance: 1000,
      cash: "1000.00",
      createdAt: "2026-01-01T00:00:00.000Z",
      archivedAt: null,
    };
    expect(meSchema.safeParse({ user: { id: "u", email: "e", name: "" }, account }).success).toBe(
      false,
    );
  });
});

it("formats USD", () => {
  expect(formatUsd("10000.00")).toBe("$10,000.00");
});
