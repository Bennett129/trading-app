import type { Metadata } from "next";
import { PageHeader } from "@/components/page-header";
import { ReplayPage } from "./replay-view";

export const metadata: Metadata = { title: "Bar replay" };

export default function Page() {
  return (
    <>
      <PageHeader
        title="Bar replay"
        description="Practice on history: the future stays hidden until you play it."
      />
      <ReplayPage />
    </>
  );
}
