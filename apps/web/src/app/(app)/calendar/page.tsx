import type { Metadata } from "next";
import { ComingSoon, PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "Calendar" };

export default function CalendarPage() {
  return (
    <>
      <PageHeader title="Calendar" description="What happened, day by day." />
      <ComingSoon
        phase="Phase 8: Calendar"
        items={[
          "Calendar view with a daily P&L heatmap",
          "Graph view: equity curve with event markers",
          "Mixed view: graph and calendar strip linked",
          "Day drawer: fills, earnings, alerts, notes",
        ]}
      />
    </>
  );
}
