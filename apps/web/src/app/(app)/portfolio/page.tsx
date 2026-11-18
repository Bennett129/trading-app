import type { Metadata } from "next";
import { ComingSoon, PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "Portfolio" };

export default function PortfolioPage() {
  return (
    <>
      <PageHeader title="Portfolio" description="Positions, orders and performance." />
      <ComingSoon
        phase="Phase 3: Paper-trading engine"
        items={[
          "Positions with cost basis and unrealised P&L",
          "Open orders with cancel / replace",
          "Fills, cash ledger, realised P&L",
          "Return vs SPY, drawdown, win rate, Sharpe",
        ]}
      />
    </>
  );
}
