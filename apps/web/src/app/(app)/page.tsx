import { DashboardGrid } from "@/components/dashboard/dashboard";
import { PageHeader } from "@/components/page-header";

export default function DashboardPage() {
  return (
    <>
      <PageHeader title="Dashboard" description="Your widgets, arranged your way." />
      <DashboardGrid />
    </>
  );
}
