import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { PortfolioView } from "./portfolio-view";

export const metadata: Metadata = { title: "Portfolio" };

export default function PortfolioPage() {
  return (
    <>
      <PageHeader
        title="Portfolio"
        description="Positions, orders and performance of your paper account."
      />
      <PortfolioView />
    </>
  );
}
