"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { searchResultSchema } from "@trading/shared";
import { Loader2, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { z } from "zod";
import { getJson } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatPct, formatPrice, trendClass } from "@/lib/format";

const searchResponse = z.object({ results: z.array(searchResultSchema) });

const isTypingTarget = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));

function useDebounced<T>(value: T, ms: number) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return debounced;
}

/** Top-bar ticker search: top 5 matches with prices, keyboard-first (`/` or Ctrl/⌘+K). */
export function SymbolSearch() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const term = useDebounced(query.trim(), 150);

  const { data, isFetching, isError } = useQuery({
    queryKey: ["search", term],
    queryFn: ({ signal }) =>
      getJson(`/api/market/search?q=${encodeURIComponent(term)}`, searchResponse, { signal }),
    enabled: term.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
  const results = term ? (data?.results ?? []) : [];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const combo = (e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey);
      if (combo || (e.key === "/" && !isTypingTarget(e.target))) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const go = (symbol: string) => {
    setOpen(false);
    setQuery("");
    inputRef.current?.blur();
    router.push(`/stocks/${encodeURIComponent(symbol)}`);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, Math.max(results.length - 1, 0)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      const pick = results[active];
      // Enter on a plausible ticker works even before results arrive.
      if (pick) go(pick.symbol);
      else if (/^[A-Za-z][A-Za-z0-9.-]{0,9}$/.test(query.trim())) go(query.trim().toUpperCase());
    } else if (e.key === "Escape") {
      setOpen(false);
      inputRef.current?.blur();
    }
  };

  const showList = open && query.trim().length > 0;
  const waiting = isFetching && results.length === 0;

  return (
    <div className="relative w-full max-w-xl">
      {isFetching ? (
        <Loader2
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 animate-spin text-muted"
          aria-hidden
        />
      ) : (
        <Search
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted"
          aria-hidden
        />
      )}
      <input
        ref={inputRef}
        type="search"
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showList && results[active] ? `${listId}-${active}` : undefined}
        aria-label="Search stocks"
        placeholder="Search stocks…"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
        onKeyDown={onKeyDown}
        className="h-9 w-full rounded-lg border bg-surface-2 pr-14 pl-9 text-sm placeholder:text-muted focus:bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <kbd
        className={cn(
          "pointer-events-none absolute top-1/2 right-2 hidden -translate-y-1/2 rounded border bg-surface px-1.5 font-mono text-[0.7rem] text-muted",
          !query && "sm:block",
        )}
      >
        Ctrl K
      </kbd>

      {showList && (
        // ARIA combobox pattern: focus stays in the input; options are tracked with
        // aria-activedescendant, so they only need to be programmatically focusable.
        <div
          id={listId}
          role="listbox"
          aria-label="Matching stocks"
          aria-busy={waiting}
          className="absolute inset-x-0 top-full z-50 mt-1 overflow-hidden rounded-lg border bg-surface shadow-lg"
        >
          {results.length === 0 ? (
            <p className="px-3 py-3 text-sm text-muted">
              {isError
                ? "Search is unavailable right now."
                : waiting || term !== query.trim()
                  ? "Searching…"
                  : "No matching symbols"}
            </p>
          ) : (
            results.map((r, i) => (
              <div
                key={r.symbol}
                id={`${listId}-${i}`}
                role="option"
                tabIndex={-1}
                aria-selected={i === active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  go(r.symbol);
                }}
                onMouseEnter={() => setActive(i)}
                className={cn(
                  "flex cursor-pointer items-center gap-3 px-3 py-2 text-sm",
                  i === active && "bg-surface-2",
                )}
              >
                <span className="w-16 shrink-0 font-mono font-semibold">{r.symbol}</span>
                <span className="min-w-0 flex-1 truncate text-muted">{r.name}</span>
                {r.price != null && (
                  <span className="num shrink-0 text-right">
                    {formatPrice(r.price)}
                    <span className={cn("ml-2 inline-block w-16 text-xs", trendClass(r.changePct))}>
                      {formatPct(r.changePct)}
                    </span>
                  </span>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
