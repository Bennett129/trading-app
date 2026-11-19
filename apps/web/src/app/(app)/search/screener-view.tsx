"use client";

import {
  SCREEN_PRESETS,
  SCREEN_UNIVERSES,
  type ScreenFiltersInput,
  type ScreenRow,
  type ScreenSortKey,
} from "@trading/shared";
import { BellOff, BellRing, Loader2, Save, Search, Trash2, X } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { Sparkline, SymbolLink } from "@/components/dashboard/bits";
import { cn } from "@/lib/cn";
import { useWatchlistMutations, useWatchlists } from "@/lib/dashboard";
import { formatPct, formatPrice, formatVolume, trendClass } from "@/lib/format";
import { parseScreenText, useSavedScreens, useScreen, useScreenMutations } from "@/lib/screener";

const BASE: ScreenFiltersInput = { universe: "all", sort: "changePct", dir: "desc" };

/** Human labels for the filter chips. */
const CHIP: Record<string, (v: number) => string> = {
  priceMin: (v) => `Price ≥ $${v}`,
  priceMax: (v) => `Price ≤ $${v}`,
  changeMin: (v) => `Day ≥ ${pct(v)}`,
  changeMax: (v) => `Day ≤ ${pct(v)}`,
  ret3MMin: (v) => `3M ≥ ${pct(v)}`,
  ret3MMax: (v) => `3M ≤ ${pct(v)}`,
  rsiMin: (v) => `RSI ≥ ${v}`,
  rsiMax: (v) => `RSI ≤ ${v}`,
  vsSma200Min: (v) => `vs 200d ≥ ${pct(v)}`,
  vsSma200Max: (v) => `vs 200d ≤ ${pct(v)}`,
  fromHighMin: (v) => `Within ${pct(-v)} of 52w high`,
  avgVolumeMin: (v) => `Avg vol ≥ ${formatVolume(v)}`,
  marketCapMin: (v) => `Mkt cap ≥ $${formatVolume(v)}`,
  marketCapMax: (v) => `Mkt cap ≤ $${formatVolume(v)}`,
  peMin: (v) => `P/E ≥ ${v}`,
  peMax: (v) => `P/E ≤ ${v}`,
  netMarginMin: (v) => `Net margin ≥ ${pct(v)}`,
  upsideMin: (v) => `Analyst upside ≥ ${pct(v)}`,
  insiderNetMin: (v) => `Insider net ≥ $${formatVolume(v)}`,
  earningsWithinDays: (v) => `Earnings within ${v}d`,
};
const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;

const COLUMNS: {
  key: ScreenSortKey;
  label: string;
  title?: string;
  cell: (r: ScreenRow) => React.ReactNode;
}[] = [
  { key: "price", label: "Price", cell: (r) => formatPrice(r.price) },
  {
    key: "changePct",
    label: "Day",
    cell: (r) => <span className={trendClass(r.changePct)}>{formatPct(r.changePct)}</span>,
  },
  {
    key: "ret3M",
    label: "3M",
    cell: (r) => <span className={trendClass(r.ret3M)}>{formatPct(r.ret3M, 1)}</span>,
  },
  {
    key: "rsi14",
    label: "RSI",
    title: "14-day RSI",
    cell: (r) => (r.rsi14 == null ? "—" : r.rsi14.toFixed(0)),
  },
  {
    key: "vsSma200",
    label: "vs 200d",
    title: "Price vs 200-day average",
    cell: (r) => <span className={trendClass(r.vsSma200)}>{formatPct(r.vsSma200, 1)}</span>,
  },
  {
    key: "fromHigh",
    label: "From high",
    title: "Distance from the 52-week high",
    cell: (r) => formatPct(r.fromHigh, 1),
  },
  {
    key: "marketCap",
    label: "Mkt cap",
    cell: (r) => (r.marketCap == null ? "—" : `$${formatVolume(r.marketCap)}`),
  },
  { key: "pe", label: "P/E", cell: (r) => (r.pe == null ? "—" : r.pe.toFixed(1)) },
  {
    key: "upside",
    label: "Upside",
    title: "To the mean analyst target",
    cell: (r) => <span className={trendClass(r.upside)}>{formatPct(r.upside, 0)}</span>,
  },
  {
    key: "insiderNet90d",
    label: "Insiders 90d",
    title: "Net open-market insider $",
    cell: (r) =>
      r.insiderNet90d == null ? (
        "—"
      ) : (
        <span className={trendClass(r.insiderNet90d)}>
          {r.insiderNet90d < 0 ? "−" : ""}${formatVolume(Math.abs(r.insiderNet90d))}
        </span>
      ),
  },
  { key: "nextEarnings", label: "Earnings", cell: (r) => r.nextEarnings?.slice(5) ?? "—" },
];

export function ScreenerView() {
  const [filters, setFilters] = useState<ScreenFiltersInput>(BASE);
  const [text, setText] = useState("");
  const [unknown, setUnknown] = useState<string[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const q = useScreen(filters);
  const result = q.data;
  const sectors = result?.sectors ?? [];
  const textId = useId();

  const set = (patch: Partial<ScreenFiltersInput>) => setFilters((f) => ({ ...f, ...patch }));
  const clear = (key: string) =>
    setFilters((f) => {
      const next = { ...f } as Record<string, unknown>;
      delete next[key];
      return next as ScreenFiltersInput;
    });

  const chips = Object.entries(filters).flatMap(([k, v]) => {
    if (v == null) return [];
    if (k === "text" && v) return [{ key: k, label: `“${v}”` }];
    if (k === "sectors" && Array.isArray(v) && v.length)
      return [{ key: k, label: (v as string[]).join(" / ") }];
    const fmt = CHIP[k];
    return fmt && typeof v === "number" ? [{ key: k, label: fmt(v) }] : [];
  });

  const sort = (key: ScreenSortKey) =>
    set({ sort: key, dir: filters.sort === key && filters.dir === "desc" ? "asc" : "desc" });

  const rows = result?.rows ?? [];
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.symbol));

  return (
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_17rem]">
      <div className="min-w-0 space-y-3">
        <section className="space-y-3 rounded-xl border bg-surface p-3" aria-label="Filters">
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const parsed = parseScreenText(text, sectors);
              setUnknown(parsed.unknown);
              setFilters((f) => ({ ...f, ...parsed.filters }));
              setText("");
            }}
          >
            <label htmlFor={textId} className="sr-only">
              Describe a screen
            </label>
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted"
                aria-hidden
              />
              <input
                id={textId}
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Try: rsi<35 pe<25 tech insider>100k earnings<14"
                className="h-9 w-full rounded-lg border bg-surface-2 pr-3 pl-8 text-sm focus:bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>
            <button
              type="submit"
              className="h-9 rounded-lg bg-accent px-3 text-sm font-semibold text-accent-fg"
            >
              Apply
            </button>
          </form>
          {unknown.length > 0 && (
            <p className="text-xs text-down">Didn't understand: {unknown.join(", ")}</p>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted">Presets:</span>
            {SCREEN_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                title={p.hint}
                onClick={() => setFilters({ ...BASE, universe: filters.universe, ...p.filters })}
                className="rounded-full border px-2.5 py-0.5 text-xs text-muted hover:border-accent/40 hover:text-accent"
              >
                {p.name}
              </button>
            ))}
          </div>

          <FilterGrid filters={filters} set={set} clear={clear} sectors={sectors} />

          {chips.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {chips.map((c) => (
                <span
                  key={c.key}
                  className="inline-flex items-center gap-1 rounded-full bg-accent/10 py-0.5 pr-1 pl-2.5 text-xs text-accent"
                >
                  {c.label}
                  <button
                    type="button"
                    onClick={() => clear(c.key)}
                    className="grid size-4 place-items-center rounded-full hover:bg-accent/20"
                    aria-label={`Remove filter ${c.label}`}
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
              <button
                type="button"
                onClick={() => setFilters({ ...BASE, universe: filters.universe })}
                className="text-xs text-muted hover:text-text"
              >
                Clear all
              </button>
            </div>
          )}
        </section>

        <section className="rounded-xl border bg-surface" aria-label="Results">
          <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2 text-sm">
            <span aria-live="polite">
              {q.isPending ? (
                <span className="inline-flex items-center gap-2 text-muted">
                  <Loader2 className="size-4 animate-spin" aria-hidden /> Screening…
                </span>
              ) : (
                <>
                  <span className="font-semibold">{result?.total ?? 0}</span>
                  <span className="text-muted"> of {result?.scanned ?? 0} match</span>
                </>
              )}
            </span>
            {q.isFetching && !q.isPending && (
              <Loader2 className="size-3.5 animate-spin text-muted" aria-hidden />
            )}
            <BulkAdd symbols={[...selected]} onDone={() => setSelected(new Set())} />
          </div>
          {result?.warnings.map((w) => (
            <p key={w} className="border-b px-3 py-1.5 text-xs text-muted">
              {w}
            </p>
          ))}
          {q.isError && <p className="p-4 text-sm text-down">{q.error.message}</p>}
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Screener results</caption>
              <thead className="text-xs text-muted">
                <tr className="border-b">
                  <th className="w-8 px-3 py-2">
                    <input
                      type="checkbox"
                      aria-label="Select all"
                      checked={allSelected}
                      onChange={() =>
                        setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.symbol)))
                      }
                    />
                  </th>
                  <SortHeader
                    label="Symbol"
                    k="symbol"
                    filters={filters}
                    onSort={sort}
                    align="left"
                  />
                  <th className="px-2 py-2 font-medium">
                    <span className="sr-only">30-day chart</span>
                  </th>
                  {COLUMNS.map((c) => (
                    <SortHeader
                      key={c.key}
                      label={c.label}
                      title={c.title}
                      k={c.key}
                      filters={filters}
                      onSort={sort}
                    />
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((r) => (
                  <tr key={r.symbol} className="hover:bg-surface-2/50">
                    <td className="px-3 py-1.5">
                      <input
                        type="checkbox"
                        aria-label={`Select ${r.symbol}`}
                        checked={selected.has(r.symbol)}
                        onChange={() =>
                          setSelected((s) => {
                            const n = new Set(s);
                            if (n.has(r.symbol)) n.delete(r.symbol);
                            else n.add(r.symbol);
                            return n;
                          })
                        }
                      />
                    </td>
                    <td className="max-w-48 px-2 py-1.5">
                      <SymbolLink symbol={r.symbol} />
                      <span className="block truncate text-xs text-muted">
                        {r.sector ?? r.name}
                      </span>
                    </td>
                    <td className="px-2 py-1.5">
                      <Sparkline values={r.spark} width={64} height={20} />
                    </td>
                    {COLUMNS.map((c) => (
                      <td key={c.key} className="num px-2 py-1.5 text-right whitespace-nowrap">
                        {c.cell(r)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {!q.isPending && rows.length === 0 && (
              <p className="p-6 text-center text-sm text-muted">
                No matches. Loosen a filter or clear them.
              </p>
            )}
          </div>
        </section>
      </div>
      <SavedScreens filters={filters} onLoad={(f) => setFilters(f)} />
    </div>
  );
}

function SortHeader({
  label,
  title,
  k,
  filters,
  onSort,
  align = "right",
}: {
  label: string;
  title?: string;
  k: ScreenSortKey;
  filters: ScreenFiltersInput;
  onSort: (k: ScreenSortKey) => void;
  align?: "left" | "right";
}) {
  const active = filters.sort === k;
  return (
    <th
      className={cn(
        "px-2 py-2 font-medium whitespace-nowrap",
        align === "left" ? "text-left" : "text-right",
      )}
      aria-sort={active ? (filters.dir === "asc" ? "ascending" : "descending") : "none"}
    >
      <button
        type="button"
        title={title}
        onClick={() => onSort(k)}
        className={cn("hover:text-text", active && "text-accent")}
      >
        {label}
        {active ? (filters.dir === "asc" ? " ▲" : " ▼") : ""}
      </button>
    </th>
  );
}

/** Compact min/max inputs for the most-used filters. Values typed as % where it makes sense. */
function FilterGrid({
  filters,
  set,
  clear,
  sectors,
}: {
  filters: ScreenFiltersInput;
  set: (p: Partial<ScreenFiltersInput>) => void;
  clear: (k: string) => void;
  sectors: string[];
}) {
  const base = useId();
  const num = (
    key: keyof ScreenFiltersInput,
    label: string,
    opts: { pct?: boolean; placeholder?: string } = {},
  ) => {
    const v = filters[key] as number | null | undefined;
    const shown = v == null ? "" : String(Math.round((opts.pct ? v * 100 : v) * 1e4) / 1e4);
    return (
      <label key={key} htmlFor={`${base}-${key}`} className="block">
        <span className="mb-0.5 block text-[0.7rem] text-muted">{label}</span>
        <input
          id={`${base}-${key}`}
          type="number"
          inputMode="decimal"
          value={shown}
          placeholder={opts.placeholder}
          onChange={(e) => {
            const raw = e.target.value;
            if (raw === "") clear(key);
            else
              set({
                [key]: opts.pct ? Number(raw) / 100 : Number(raw),
              } as Partial<ScreenFiltersInput>);
          }}
          className="h-8 w-full rounded-lg border bg-surface-2 px-2 text-sm focus:bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>
    );
  };
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
      <label htmlFor={`${base}-universe`} className="block">
        <span className="mb-0.5 block text-[0.7rem] text-muted">Universe</span>
        <select
          id={`${base}-universe`}
          value={filters.universe ?? "all"}
          onChange={(e) => set({ universe: e.target.value as ScreenFiltersInput["universe"] })}
          className="h-8 w-full rounded-lg border bg-surface-2 px-2 text-sm"
        >
          {SCREEN_UNIVERSES.map((u) => (
            <option key={u} value={u}>
              {u === "all" ? "Large caps + yours" : u === "watchlists" ? "Watchlists" : "Holdings"}
            </option>
          ))}
        </select>
      </label>
      <label htmlFor={`${base}-sector`} className="block">
        <span className="mb-0.5 block text-[0.7rem] text-muted">Sector</span>
        <select
          id={`${base}-sector`}
          value={filters.sectors?.[0] ?? ""}
          onChange={(e) => (e.target.value ? set({ sectors: [e.target.value] }) : clear("sectors"))}
          className="h-8 w-full rounded-lg border bg-surface-2 px-2 text-sm"
        >
          <option value="">Any</option>
          {sectors.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </label>
      {num("rsiMin", "RSI min", { placeholder: "0" })}
      {num("rsiMax", "RSI max", { placeholder: "100" })}
      {num("peMax", "P/E max")}
      {num("upsideMin", "Upside min %", { pct: true })}
      {num("vsSma200Min", "vs 200d min %", { pct: true })}
      {num("ret3MMin", "3M return min %", { pct: true })}
      {num("priceMin", "Price min $")}
      {num("netMarginMin", "Net margin min %", { pct: true })}
      {num("insiderNetMin", "Insider net min $")}
      {num("earningsWithinDays", "Earnings within days")}
    </div>
  );
}

function BulkAdd({ symbols, onDone }: { symbols: string[]; onDone: () => void }) {
  const lists = useWatchlists();
  const m = useWatchlistMutations();
  const [listId, setListId] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const id = useId();
  const target = listId || lists.data?.[0]?.id || "";
  if (symbols.length === 0)
    return msg ? <span className="ml-auto text-xs text-up">{msg}</span> : null;
  return (
    <span className="ml-auto flex items-center gap-1.5">
      <label htmlFor={id} className="text-xs text-muted">
        Add {symbols.length} to
      </label>
      <select
        id={id}
        value={target}
        onChange={(e) => setListId(e.target.value)}
        className="h-7 rounded-md border bg-surface-2 px-1 text-xs"
      >
        {lists.data?.map((l) => (
          <option key={l.id} value={l.id}>
            {l.name}
          </option>
        ))}
      </select>
      <button
        type="button"
        disabled={!target || m.addSymbol.isPending}
        onClick={async () => {
          let ok = 0;
          for (const symbol of symbols) {
            await m.addSymbol.mutateAsync({ id: target, symbol }).then(
              () => ok++,
              () => {},
            );
          }
          setMsg(`Added ${ok} to the watchlist.`);
          onDone();
        }}
        className="h-7 rounded-md bg-accent px-2 text-xs font-semibold text-accent-fg disabled:opacity-50"
      >
        Add
      </button>
    </span>
  );
}

function SavedScreens({
  filters,
  onLoad,
}: {
  filters: ScreenFiltersInput;
  onLoad: (f: ScreenFiltersInput) => void;
}) {
  const screens = useSavedScreens();
  const m = useScreenMutations();
  const [name, setName] = useState("");
  const id = useId();
  const sorted = useMemo(() => screens.data ?? [], [screens.data]);
  return (
    <aside className="rounded-xl border bg-surface" aria-label="Saved screens">
      <h2 className="border-b px-3 py-2 text-sm font-semibold">Saved screens</h2>
      <form
        className="flex gap-1 border-b p-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          m.create.mutate({ name: name.trim(), filters }, { onSuccess: () => setName("") });
        }}
      >
        <label htmlFor={id} className="sr-only">
          Screen name
        </label>
        <input
          id={id}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={60}
          placeholder="Name this screen"
          className="h-8 min-w-0 flex-1 rounded-lg border bg-surface-2 px-2 text-sm"
        />
        <button
          type="submit"
          className="grid size-8 place-items-center rounded-lg text-accent hover:bg-accent/10"
          aria-label="Save current filters"
        >
          <Save className="size-4" />
        </button>
      </form>
      {m.create.error && <p className="px-3 py-1 text-xs text-down">{m.create.error.message}</p>}
      {sorted.length === 0 ? (
        <p className="p-3 text-xs text-muted">
          Save the current filters to re-run them later. Turn on the bell to get a notification when
          new stocks match after the close.
        </p>
      ) : (
        <ul className="divide-y">
          {sorted.map((s) => (
            <li key={s.id} className="flex items-center gap-1 px-2 py-1.5">
              <button
                type="button"
                onClick={() => onLoad(s.filters)}
                className="min-w-0 flex-1 truncate rounded px-1 text-left text-sm hover:text-accent"
              >
                {s.name}
              </button>
              <button
                type="button"
                onClick={() => m.update.mutate({ id: s.id, alert: !s.alert })}
                aria-pressed={s.alert}
                aria-label={
                  s.alert
                    ? `Stop daily alerts for ${s.name}`
                    : `Alert me about new matches for ${s.name}`
                }
                className={cn(
                  "grid size-7 place-items-center rounded",
                  s.alert ? "text-accent" : "text-muted hover:text-text",
                )}
              >
                {s.alert ? <BellRing className="size-3.5" /> : <BellOff className="size-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => m.remove.mutate(s.id)}
                aria-label={`Delete ${s.name}`}
                className="grid size-7 place-items-center rounded text-muted hover:text-down"
              >
                <Trash2 className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}
