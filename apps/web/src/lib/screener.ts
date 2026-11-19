"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ScreenFiltersInput, savedScreenSchema, screenResultSchema } from "@trading/shared";
import { z } from "zod";
import { sendJson } from "./api";

export { parseScreenText } from "@trading/shared";

export function useScreen(filters: ScreenFiltersInput) {
  return useQuery({
    queryKey: ["screen", filters],
    queryFn: () => sendJson("POST", "/api/screener/query", filters, screenResultSchema),
    placeholderData: keepPreviousData,
    // Poll while company data is still being fetched in the background.
    refetchInterval: (q) => {
      const c = q.state.data?.companyData;
      return c?.enabled && c.ready < c.total ? 15_000 : 120_000;
    },
  });
}

const screensSchema = z.object({ screens: z.array(savedScreenSchema) });

export function useSavedScreens() {
  return useQuery({
    queryKey: ["screens"],
    queryFn: async ({ signal }) => {
      const res = await fetch("/api/me/screens", { signal, cache: "no-store" });
      if (!res.ok) throw new Error("Couldn't load saved screens");
      return screensSchema.parse(await res.json()).screens;
    },
  });
}

export function useScreenMutations() {
  const qc = useQueryClient();
  const invalidate = () => void qc.invalidateQueries({ queryKey: ["screens"] });
  return {
    create: useMutation({
      mutationFn: (b: { name: string; filters: ScreenFiltersInput; alert?: boolean }) =>
        sendJson("POST", "/api/me/screens", b, savedScreenSchema),
      onSettled: invalidate,
    }),
    update: useMutation({
      mutationFn: ({
        id,
        ...b
      }: {
        id: string;
        name?: string;
        alert?: boolean;
        filters?: ScreenFiltersInput;
      }) => sendJson("PATCH", `/api/me/screens/${id}`, b, savedScreenSchema),
      onSettled: invalidate,
    }),
    remove: useMutation({
      mutationFn: (id: string) =>
        sendJson("DELETE", `/api/me/screens/${id}`, undefined, z.unknown()),
      onSettled: invalidate,
    }),
  };
}
