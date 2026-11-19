import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { ScreenerView } from "./screener-view";

export const metadata: Metadata = { title: "Screener" };

export default function ScreenerPage() {
  return (
    <>
      <PageHeader
        title="Screener"
        description="Find stocks by technicals, fundamentals, analysts and insider activity."
      />
      <ScreenerView />
    </>
  );
}
