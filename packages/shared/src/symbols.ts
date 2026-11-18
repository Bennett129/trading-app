export interface SymbolEntry {
  symbol: string;
  name: string;
  exchange?: string;
}

/**
 * Rank symbols for the top-bar search. Order: exact ticker > ticker prefix > word in the
 * company name starting with the query > substring matches. `boost` lets callers favour
 * holdings, watchlist names or high-volume tickers.
 */
export function rankSymbols<T extends SymbolEntry>(
  query: string,
  entries: readonly T[],
  limit = 5,
  boost: (entry: T) => number = () => 0,
): T[] {
  const q = query.trim().toUpperCase();
  if (!q) return [];
  const scored: { entry: T; score: number }[] = [];
  for (const entry of entries) {
    const sym = entry.symbol.toUpperCase();
    const name = entry.name.toUpperCase();
    let score: number;
    if (sym === q) score = 1000;
    else if (sym.startsWith(q)) score = 600 - (sym.length - q.length);
    else if (name.split(/[\s.,&-]+/).some((w) => w.startsWith(q))) score = 300;
    else if (name.includes(q)) score = 150;
    else if (sym.includes(q)) score = 100;
    else continue;
    scored.push({ entry, score: score + boost(entry) });
  }
  scored.sort((a, b) => b.score - a.score || a.entry.symbol.localeCompare(b.entry.symbol));
  return scored.slice(0, limit).map((s) => s.entry);
}
