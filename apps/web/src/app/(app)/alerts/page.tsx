import type { Metadata } from "next";
import { ComingSoon, PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "Alerts" };

export default function AlertsPage() {
  return (
    <>
      <PageHeader title="Alerts" description="Every alert and action line, across all symbols." />
      <ComingSoon
        phase="Phase 5: Lines & alerts"
        items={[
          "Price and trendline alerts",
          "Stop, take-profit and trailing-stop lines",
          "Distance-to-trigger for each line",
          "In-app and email delivery",
        ]}
      />
    </>
  );
}
