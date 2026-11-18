"use client";

import * as Popover from "@radix-ui/react-popover";
import { Star } from "lucide-react";
import { cn } from "@/lib/cn";
import { useWatchlistMutations, useWatchlists } from "@/lib/dashboard";

/** Star button: add or remove a symbol from any of the user's watchlists. */
export function WatchButton({ symbol }: { symbol: string }) {
  const lists = useWatchlists();
  const m = useWatchlistMutations();
  const inLists = (lists.data ?? []).filter((l) => l.symbols.includes(symbol));
  const watched = inLists.length > 0;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={cn(
            "inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium",
            watched ? "border-accent/40 text-accent" : "text-muted hover:text-text",
          )}
          aria-label={watched ? `${symbol} is on your watchlist` : `Add ${symbol} to a watchlist`}
        >
          <Star className={cn("size-3.5", watched && "fill-current")} aria-hidden />
          {watched ? "Watching" : "Watch"}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={6}
          className="z-50 w-56 rounded-xl border bg-surface p-2 shadow-xl"
        >
          <p className="px-2 pb-1 text-xs font-medium text-muted">Watchlists</p>
          {(lists.data ?? []).map((l) => {
            const on = l.symbols.includes(symbol);
            return (
              <label
                key={l.id}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-surface-2"
              >
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() =>
                    on
                      ? m.removeSymbol.mutate({ id: l.id, symbol })
                      : m.addSymbol.mutate({ id: l.id, symbol })
                  }
                  className="accent-(--accent)"
                />
                {l.name}
              </label>
            );
          })}
          {(m.addSymbol.error || m.removeSymbol.error) && (
            <p role="alert" className="px-2 pt-1 text-xs text-down">
              {(m.addSymbol.error ?? m.removeSymbol.error)?.message}
            </p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
