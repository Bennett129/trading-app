"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type Dashboard,
  dashboardSchema,
  eventsFeedSchema,
  moversSchema,
  newsResponseSchema,
  snapshotsResponseSchema,
  sparklinesResponseSchema,
  watchlistSchema,
  watchlistsResponseSchema,
} from "@trading/shared";
import { z } from "zod";
import { getJson, sendJson } from "./api";

const symbolsKey = (symbols: string[]) => [...new Set(symbols)].sort().join(",");

export function useSnapshots(symbols: string[]) {
  const key = symbolsKey(symbols);
  return useQuery({
    queryKey: ["snapshots", key],
    queryFn: ({ signal }) =>
      getJson(`/api/market/snapshots?symbols=${encodeURIComponent(key)}`, snapshotsResponseSchema, {
        signal,
      }),
    enabled: key.length > 0,
    refetchInterval: 15_000,
    placeholderData: keepPreviousData,
    select: (d) => d.snapshots,
  });
}

export function useSparklines(symbols: string[]) {
  const key = symbolsKey(symbols);
  return useQuery({
    queryKey: ["sparklines", key],
    queryFn: ({ signal }) =>
      getJson(
        `/api/market/sparklines?symbols=${encodeURIComponent(key)}`,
        sparklinesResponseSchema,
        { signal },
      ),
    enabled: key.length > 0,
    refetchInterval: 60_000,
    placeholderData: keepPreviousData,
    select: (d) => d.sparklines,
  });
}

export function useMovers() {
  return useQuery({
    queryKey: ["movers"],
    queryFn: ({ signal }) => getJson("/api/market/movers", moversSchema, { signal }),
    refetchInterval: 60_000,
  });
}

export function useNews(symbols: string[], limit = 15) {
  const key = symbolsKey(symbols);
  return useQuery({
    queryKey: ["news", key, limit],
    queryFn: ({ signal }) =>
      getJson(
        `/api/market/news?symbols=${encodeURIComponent(key)}&limit=${limit}`,
        newsResponseSchema,
        { signal },
      ),
    refetchInterval: 5 * 60_000,
    select: (d) => d.news,
  });
}

export function useEventsFeed() {
  return useQuery({
    queryKey: ["events-feed"],
    queryFn: ({ signal }) => getJson("/api/me/events-feed", eventsFeedSchema, { signal }),
    staleTime: 30 * 60_000,
  });
}

// --- watchlists ----------------------------------------------------------------------------

export function useWatchlists() {
  return useQuery({
    queryKey: ["watchlists"],
    queryFn: ({ signal }) => getJson("/api/me/watchlists", watchlistsResponseSchema, { signal }),
    select: (d) => d.watchlists,
  });
}

function useInvalidateWatchlists() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ["watchlists"] });
    void qc.invalidateQueries({ queryKey: ["events-feed"] });
  };
}

export function useWatchlistMutations() {
  const invalidate = useInvalidateWatchlists();
  const ok = z.unknown();
  return {
    create: useMutation({
      mutationFn: (name: string) =>
        sendJson("POST", "/api/me/watchlists", { name }, watchlistSchema),
      onSettled: invalidate,
    }),
    rename: useMutation({
      mutationFn: ({ id, name }: { id: string; name: string }) =>
        sendJson("PATCH", `/api/me/watchlists/${id}`, { name }, ok),
      onSettled: invalidate,
    }),
    remove: useMutation({
      mutationFn: (id: string) => sendJson("DELETE", `/api/me/watchlists/${id}`, undefined, ok),
      onSettled: invalidate,
    }),
    addSymbol: useMutation({
      mutationFn: ({ id, symbol }: { id: string; symbol: string }) =>
        sendJson("POST", `/api/me/watchlists/${id}/items`, { symbol }, ok),
      onSettled: invalidate,
    }),
    removeSymbol: useMutation({
      mutationFn: ({ id, symbol }: { id: string; symbol: string }) =>
        sendJson(
          "DELETE",
          `/api/me/watchlists/${id}/items/${encodeURIComponent(symbol)}`,
          undefined,
          ok,
        ),
      onSettled: invalidate,
    }),
  };
}

// --- dashboard layout ----------------------------------------------------------------------

export function useDashboard() {
  return useQuery({
    queryKey: ["dashboard"],
    queryFn: ({ signal }) =>
      getJson("/api/me/dashboard", z.object({ dashboard: dashboardSchema.nullable() }), {
        signal,
      }),
    select: (d) => d.dashboard,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function useSaveDashboard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (d: Dashboard) => sendJson("PUT", "/api/me/dashboard", d, z.unknown()),
    onSuccess: (_r, d) => qc.setQueryData(["dashboard"], { dashboard: d }),
  });
}

export function useResetDashboard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => sendJson("DELETE", "/api/me/dashboard", undefined, z.unknown()),
    onSuccess: () => qc.setQueryData(["dashboard"], { dashboard: null }),
  });
}
