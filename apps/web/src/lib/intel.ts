"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  intelStatusSchema,
  stockAnalystsSchema,
  stockEventsSchema,
  stockInsidersSchema,
  stockLevelsSchema,
  stockOverviewSchema,
} from "@trading/shared";
import { ApiError, getJson } from "./api";

const enc = encodeURIComponent;
const HOUR = 3_600_000;

/** Don't hammer market-intel when it's down or unconfigured: those won't fix themselves on retry. */
const retry = (count: number, err: Error) =>
  !(err instanceof ApiError && (err.status === 503 || err.status === 404)) && count < 2;

export function useIntelStatus() {
  return useQuery({
    queryKey: ["intel-status"],
    queryFn: ({ signal }) => getJson("/api/intel/status", intelStatusSchema, { signal }),
    staleTime: 60_000,
  });
}

export function useOverview(symbol: string) {
  return useQuery({
    queryKey: ["intel", "overview", symbol],
    queryFn: ({ signal }) =>
      getJson(`/api/stocks/${enc(symbol)}/overview`, stockOverviewSchema, { signal }),
    staleTime: HOUR,
    retry,
  });
}

export function useStockEvents(symbol: string, from: string | null, to: string | null) {
  return useQuery({
    queryKey: ["intel", "events", symbol, from, to],
    queryFn: ({ signal }) =>
      getJson(`/api/stocks/${enc(symbol)}/events?from=${from}&to=${to}`, stockEventsSchema, {
        signal,
      }),
    enabled: Boolean(from && to),
    staleTime: HOUR,
    placeholderData: keepPreviousData,
    retry,
  });
}

export function useLevels(symbol: string, enabled = true) {
  return useQuery({
    queryKey: ["intel", "levels", symbol],
    queryFn: ({ signal }) =>
      getJson(`/api/stocks/${enc(symbol)}/levels`, stockLevelsSchema, { signal }),
    enabled,
    staleTime: 30 * 60_000,
    retry,
  });
}

export function useAnalysts(symbol: string, enabled = true) {
  return useQuery({
    queryKey: ["intel", "analysts", symbol],
    queryFn: ({ signal }) =>
      getJson(`/api/stocks/${enc(symbol)}/analysts`, stockAnalystsSchema, { signal }),
    enabled,
    staleTime: HOUR,
    retry,
  });
}

export function useInsiders(symbol: string, enabled = true) {
  return useQuery({
    queryKey: ["intel", "insiders", symbol],
    queryFn: ({ signal }) =>
      getJson(`/api/stocks/${enc(symbol)}/insiders`, stockInsidersSchema, { signal }),
    enabled,
    staleTime: HOUR,
    retry,
  });
}

/** Plain-English reason for a failed intel request. */
export function intelErrorText(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.reason) {
      case "unconfigured":
        return "Company data is off: start market-intel and set MARKET_INTEL_URL in the API's .env.";
      case "unreachable":
        return "market-intel isn't running. Start it with `uv run mi serve` in ../market-intel.";
      case "dataset_unavailable":
        return "This needs Yahoo Finance, which is switched off in market-intel.";
      case "not_found":
        return "No company data for this symbol (ETFs and funds have no SEC filings).";
      default:
        return err.message;
    }
  }
  return "Couldn't load company data.";
}
