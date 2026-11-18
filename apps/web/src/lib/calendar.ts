"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type CreateNote,
  calendarDayDetailSchema,
  calendarSchema,
  noteSchema,
} from "@trading/shared";
import { z } from "zod";
import { getJson, sendJson } from "./api";

export function useCalendar(from: string, to: string) {
  return useQuery({
    queryKey: ["calendar", from, to],
    queryFn: ({ signal }) =>
      getJson(`/api/me/calendar?from=${from}&to=${to}`, calendarSchema, { signal }),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
}

export function useCalendarDay(date: string | null) {
  return useQuery({
    queryKey: ["calendar-day", date],
    queryFn: ({ signal }) =>
      getJson(`/api/me/calendar/day/${date}`, calendarDayDetailSchema, { signal }),
    enabled: Boolean(date),
  });
}

export function useNoteMutations() {
  const qc = useQueryClient();
  const invalidate = () => void qc.invalidateQueries({ queryKey: ["calendar"] });
  return {
    create: useMutation({
      mutationFn: (n: CreateNote) => sendJson("POST", "/api/me/notes", n, noteSchema),
      onSettled: invalidate,
    }),
    remove: useMutation({
      mutationFn: (id: string) => sendJson("DELETE", `/api/me/notes/${id}`, undefined, z.unknown()),
      onSettled: invalidate,
    }),
  };
}
