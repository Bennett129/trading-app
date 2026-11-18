import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { AlertsView } from "./alerts-view";

export const metadata: Metadata = { title: "Alerts" };

export default function AlertsPage() {
  return (
    <>
      <PageHeader
        title="Alerts"
        description="Price and trendline alerts across all symbols, plus your working stops and limits."
      />
      <AlertsView />
    </>
  );
}
