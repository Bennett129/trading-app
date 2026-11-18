"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type EquityRange,
  equityResponseSchema,
  fillsResponseSchema,
  orderSchema,
  ordersResponseSchema,
  portfolioSchema,
} from "@trading/shared";
import { getJson, sendJson } from "./api";

export function usePortfolio() {
  return useQuery({
    queryKey: ["portfolio"],
    queryFn: ({ signal }) => getJson("/api/me/portfolio", portfolioSchema, { signal }),
    refetchInterval: 15_000,
  });
}

export function useOrders(status: "open" | "closed", symbol?: string) {
  const q = new URLSearchParams({ status, limit: "50" });
  if (symbol) q.set("symbol", symbol);
  return useQuery({
    queryKey: ["orders", status, symbol ?? "all"],
    queryFn: ({ signal }) => getJson(`/api/me/orders?${q}`, ordersResponseSchema, { signal }),
    select: (d) => d.orders,
    refetchInterval: status === "open" ? 15_000 : false,
  });
}

export function useFills(symbol?: string) {
  const q = new URLSearchParams({ limit: "50" });
  if (symbol) q.set("symbol", symbol);
  return useQuery({
    queryKey: ["fills", symbol ?? "all"],
    queryFn: ({ signal }) => getJson(`/api/me/fills?${q}`, fillsResponseSchema, { signal }),
    select: (d) => d.fills,
  });
}

export function useEquity(range: EquityRange) {
  return useQuery({
    queryKey: ["portfolio", "equity", range],
    queryFn: ({ signal }) =>
      getJson(`/api/me/equity?range=${range}`, equityResponseSchema, { signal }),
    refetchInterval: 60_000,
  });
}

/** Everything that changes when an order is placed, filled or cancelled. */
export function useInvalidateTrading() {
  const qc = useQueryClient();
  return () => {
    for (const key of ["portfolio", "orders", "fills", "order-preview"]) {
      void qc.invalidateQueries({ queryKey: [key] });
    }
  };
}

export function useCancelOrder() {
  const invalidate = useInvalidateTrading();
  return useMutation({
    mutationFn: (id: string) => sendJson("DELETE", `/api/me/orders/${id}`, undefined, orderSchema),
    onSettled: invalidate,
  });
}
