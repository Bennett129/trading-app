import { describe, expect, it } from "vitest";
import { parseScreenText, screenFiltersSchema } from "./screener";

const SECTORS = ["Technology", "Healthcare", "Energy"];

describe("parseScreenText", () => {
  it("turns comparisons, sectors and words into filters", () => {
    const { filters, unknown } = parseScreenText(
      "rsi<35 pe<=20 tech cap>10b upside>15% 3m>10 insider>100k earnings<7 apple",
      SECTORS,
    );
    expect(unknown).toEqual([]);
    expect(filters).toEqual({
      rsiMax: 35,
      peMax: 20,
      sectors: ["Technology"],
      marketCapMin: 10e9,
      upsideMin: 0.15,
      ret3MMin: 0.1, // percentage fields accept plain numbers as %
      insiderNetMin: 100_000,
      earningsWithinDays: 7,
      text: "apple",
    });
    expect(screenFiltersSchema.safeParse(filters).success).toBe(true);
  });

  it("reports what it can't parse", () => {
    const { filters, unknown } = parseScreenText("foo>bar margin>x ene", SECTORS);
    expect(unknown).toEqual(["foo>bar", "margin>x"]);
    expect(filters).toEqual({ sectors: ["Energy"] });
  });

  it("does not treat short words as sectors", () => {
    expect(parseScreenText("te", SECTORS).filters).toEqual({ text: "te" });
  });
});
