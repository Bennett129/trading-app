import { ComingSoon, PageHeader } from "@/components/page-header";

export default function DashboardPage() {
  return (
    <>
      <PageHeader title="Dashboard" description="Your widgets, arranged your way." />
      <ComingSoon
        phase="Phase 7: Dashboard"
        items={[
          "Drag-and-drop, resizable widget grid",
          "Watchlist, stock shortcuts, portfolio performance, trending",
          "Market heatmap, upcoming events, insider feed, analyst moves",
          "Positions & orders, market pulse, news, active alerts",
        ]}
      />
    </>
  );
}
