"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type CreateReplay,
  type ReplayOrderInput,
  type ReplayView,
  replayListSchema,
  replayViewSchema,
} from "@trading/shared";
import { z } from "zod";
import { getJson, sendJson } from "./api";

export function useReplays() {
  return useQuery({
    queryKey: ["replays"],
    queryFn: ({ signal }) => getJson("/api/replay/sessions", replayListSchema, { signal }),
    select: (d) => d.sessions,
  });
}

export function useReplay(id: string | null) {
  return useQuery({
    queryKey: ["replay", id],
    queryFn: ({ signal }) => getJson(`/api/replay/sessions/${id}`, replayViewSchema, { signal }),
    enabled: Boolean(id),
  });
}

export function useReplayMutations(id: string | null) {
  const qc = useQueryClient();
  const put = (v: ReplayView) => qc.setQueryData(["replay", v.id], v);
  const lists = () => void qc.invalidateQueries({ queryKey: ["replays"] });
  return {
    create: useMutation({
      mutationFn: (b: CreateReplay) =>
        sendJson("POST", "/api/replay/sessions", b, replayViewSchema),
      onSuccess: (v) => {
        put(v);
        lists();
      },
    }),
    step: useMutation({
      mutationFn: (bars: number) =>
        sendJson("POST", `/api/replay/sessions/${id}/step`, { bars }, replayViewSchema),
      onSuccess: put,
    }),
    order: useMutation({
      mutationFn: (o: ReplayOrderInput) =>
        sendJson("POST", `/api/replay/sessions/${id}/orders`, o, replayViewSchema),
      onSuccess: put,
    }),
    cancel: useMutation({
      mutationFn: (orderId: string) =>
        sendJson(
          "DELETE",
          `/api/replay/sessions/${id}/orders/${orderId}`,
          undefined,
          replayViewSchema,
        ),
      onSuccess: put,
    }),
    remove: useMutation({
      mutationFn: (sid: string) =>
        sendJson("DELETE", `/api/replay/sessions/${sid}`, undefined, z.unknown()),
      onSuccess: lists,
    }),
  };
}
