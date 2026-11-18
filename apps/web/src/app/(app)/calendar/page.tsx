import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { CalendarView } from "./calendar-view";

export const metadata: Metadata = { title: "Calendar" };

export default function CalendarPage() {
  return (
    <>
      <PageHeader title="Calendar" description="What happened, day by day." />
      <CalendarView />
    </>
  );
}
