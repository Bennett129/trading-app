import { assetSchema, DATA_SOURCES, normalizeSymbol } from "@trading/shared";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";
import { apiGet } from "@/lib/api-server";
import { StockView } from "./stock-view";

type Props = { params: Promise<{ symbol: string }> };

const assetResponse = assetSchema.extend({ source: z.enum(DATA_SOURCES) });

const symbolOf = async (params: Props["params"]) =>
  normalizeSymbol(decodeURIComponent((await params).symbol));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: await symbolOf(params) };
}

export default async function StockPage({ params }: Props) {
  const symbol = await symbolOf(params);
  const asset = await apiGet(`/api/market/assets/${encodeURIComponent(symbol)}`, assetResponse);
  if (!asset) notFound();
  return <StockView asset={asset} source={asset.source} />;
}
