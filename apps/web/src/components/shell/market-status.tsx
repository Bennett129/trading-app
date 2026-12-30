"use client";

import { focusManager } from "@tanstack/react-query";
import { approximateUsSession, type MarketSession, marketStatusSchema } from "@trading/shared";
import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";

const LABELS: Record<MarketSession, string> = {
  pre: "Pre-market",
  open: "Market open",
  post: "After hours",
  closed: "Market closed",
};

const DOT: Record<MarketSession, string> = {
  pre: "bg-amber-500",
  open: "bg-up",
  post: "bg-amber-500",
  closed: "bg-muted",
};

export function MarketStatus() {
  const [session, setSession] = useState<MarketSession | null>(null);
  const [live, setLive] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch("/api/market/status", { cache: "no-store" });
        const status = marketStatusSchema.parse(await res.json());
        if (!cancelled) {
          setSession(status.session);
          setLive(status.live);
        }
      } catch {
        // API down: fall back to a local clock-based estimate.
        if (!cancelled) {
          setSession(approximateUsSession());
          setLive(false);
        }
      }
    };
    void load();
    // Same rule as React Query's polling: nothing while the tab is hidden or idle.
    const id = setInterval(() => {
      if (focusManager.isFocused()) void load();
    }, 60_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  if (!session) return <div className="hidden h-7 w-28 lg:block" aria-hidden />;

  return (
    <div
      className="hidden items-center gap-2 rounded-full glass px-3 py-1 text-xs whitespace-nowrap text-muted lg:flex"
      title={
        live ? undefined : "Estimated from the NYSE calendar (holidays and early closes included)"
      }
    >
      <span className={cn("size-2 rounded-full", DOT[session])} aria-hidden />
      <span>
        {LABELS[session]}
        {!live && <span className="sr-only"> (estimated)</span>}
      </span>
    </div>
  );
}
