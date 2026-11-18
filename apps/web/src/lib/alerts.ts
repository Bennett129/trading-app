"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type AmendOrder,
  alertSchema,
  alertsResponseSchema,
  type CreateAlert,
  notificationsResponseSchema,
  orderSchema,
  type UpdateAlert,
} from "@trading/shared";
import { z } from "zod";
import { getJson, sendJson } from "./api";
import { useInvalidateTrading } from "./trading";

export function useAlerts(symbol?: string) {
  const q = new URLSearchParams({ status: "all" });
  if (symbol) q.set("symbol", symbol);
  return useQuery({
    queryKey: ["alerts", symbol ?? "all"],
    queryFn: ({ signal }) => getJson(`/api/me/alerts?${q}`, alertsResponseSchema, { signal }),
    select: (d) => d.alerts,
    refetchInterval: 30_000,
  });
}

function useInvalidateAlerts() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ["alerts"] });
    void qc.invalidateQueries({ queryKey: ["notifications"] });
  };
}

export function useCreateAlert() {
  const invalidate = useInvalidateAlerts();
  return useMutation({
    mutationFn: (body: CreateAlert) => sendJson("POST", "/api/me/alerts", body, alertSchema),
    onSettled: invalidate,
  });
}

export function useUpdateAlert() {
  const invalidate = useInvalidateAlerts();
  return useMutation({
    mutationFn: ({ id, ...body }: UpdateAlert & { id: string }) =>
      sendJson("PATCH", `/api/me/alerts/${id}`, body, alertSchema),
    onSettled: invalidate,
  });
}

export function useDeleteAlert() {
  const invalidate = useInvalidateAlerts();
  return useMutation({
    mutationFn: (id: string) => sendJson("DELETE", `/api/me/alerts/${id}`, undefined, z.unknown()),
    onSettled: invalidate,
  });
}

export function useAmendOrder() {
  const invalidate = useInvalidateTrading();
  return useMutation({
    mutationFn: ({ id, ...body }: AmendOrder & { id: string }) =>
      sendJson("PATCH", `/api/me/orders/${id}`, body, orderSchema),
    onSettled: invalidate,
  });
}

export function useNotifications() {
  return useQuery({
    queryKey: ["notifications"],
    queryFn: ({ signal }) =>
      getJson("/api/me/notifications?limit=30", notificationsResponseSchema, { signal }),
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
  });
}

export function useMarkRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[] | "all") =>
      sendJson("POST", "/api/me/notifications/read", { ids }, notificationsResponseSchema),
    onSuccess: (data) => qc.setQueryData(["notifications"], data),
  });
}
