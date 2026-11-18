"use client";

import { rankSymbols } from "@trading/shared";
import { Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { POPULAR_SYMBOLS } from "@/lib/symbols";

const isTypingTarget = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));

/** Top-bar ticker search: top 5 matches, keyboard-first (`/` or Ctrl/⌘+K to focus). */
export function SymbolSearch() {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);

  const results = useMemo(() => rankSymbols(query, POPULAR_SYMBOLS, 5), [query]);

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
      if (pick) go(pick.symbol);
    } else if (e.key === "Escape") {
      setOpen(false);
      inputRef.current?.blur();
    }
  };

  const showList = open && query.trim().length > 0;

  return (
    <div className="relative w-full max-w-xl">
      <Search
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted"
        aria-hidden
      />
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
      <kbd className="pointer-events-none absolute top-1/2 right-2 hidden -translate-y-1/2 rounded border bg-surface px-1.5 font-mono text-[0.7rem] text-muted sm:block">
        Ctrl K
      </kbd>

      {showList && (
        // ARIA combobox pattern: focus stays in the input; options are tracked with
        // aria-activedescendant, so they only need to be programmatically focusable.
        <div
          id={listId}
          role="listbox"
          aria-label="Matching stocks"
          className="absolute inset-x-0 top-full z-50 mt-1 overflow-hidden rounded-lg border bg-surface shadow-lg"
        >
          {results.length === 0 ? (
            <p className="px-3 py-3 text-sm text-muted">No matching symbols</p>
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
                <span className="truncate text-muted">{r.name}</span>
                <span className="ml-auto text-xs text-muted">{r.exchange}</span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
