import type { Metadata } from "next";
import { ComingSoon, PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "Screener" };

export default function ScreenerPage() {
  return (
    <>
      <PageHeader
        title="Screener"
        description="Find stocks by fundamentals, technicals and insider activity."
      />
      <ComingSoon
        phase="Phase 9: Screener"
        items={[
          "Filter builder: sector, market cap, P/E, RSI, insider buying…",
          "Presets: insider cluster buys, estimate upgrades, oversold quality",
          "Saved screens with alerts on new matches",
          "Bulk add results to a watchlist",
        ]}
      />
    </>
  );
}
