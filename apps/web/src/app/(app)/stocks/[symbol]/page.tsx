import type { Metadata } from "next";
import { ComingSoon, PageHeader } from "@/components/page-header";

type Props = { params: Promise<{ symbol: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: decodeURIComponent((await params).symbol).toUpperCase() };
}

export default async function StockPage({ params }: Props) {
  const symbol = decodeURIComponent((await params).symbol).toUpperCase();
  return (
    <>
      <PageHeader title={symbol} description="Price chart, data layers and action lines." />
      <ComingSoon
        phase="Phase 2: Stock page"
        items={[
          "Chart with 1D / 1W / 1M / 6M / 1Y / All / custom ranges",
          "Earnings, dividend, insider and analyst markers",
          "Auto support/resistance and trend channels",
          "Order ticket and data panels from market-intel",
        ]}
      />
    </>
  );
}
