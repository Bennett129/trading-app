"use client";

import type { ChartEvent, IntelMeta, StockAnalysts, StockOverview } from "@trading/shared";
import { ExternalLink, Info, Loader2 } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useId, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { formatPct, formatPrice, formatVolume, trendClass } from "@/lib/format";
import { intelErrorText, useAnalysts, useInsiders, useOverview } from "@/lib/intel";

const TABS = ["Stats", "Analysts", "Insiders", "Events"] as const;
type Tab = (typeof TABS)[number];

/** Company data from market-intel, in tabs. Each tab loads only when first opened. */
export function CompanyPanels({
  symbol,
  events,
  eventsMeta,
  eventsError,
}: {
  symbol: string;
  events: ChartEvent[];
  eventsMeta?: IntelMeta;
  eventsError?: unknown;
}) {
  const [tab, setTab] = useState<Tab>("Stats");
  const [seen, setSeen] = useState<Set<Tab>>(() => new Set(["Stats"]));
  const base = useId();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const select = (t: Tab) => {
    setTab(t);
    setSeen((s) => new Set(s).add(t));
  };
  const onKey = (e: KeyboardEvent, i: number) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = (i + d + TABS.length) % TABS.length;
    select(TABS[next] as Tab);
    refs.current[next]?.focus();
  };

  return (
    <section aria-label={`${symbol} company data`} className="rounded-xl border bg-surface">
      <div role="tablist" aria-label="Company data" className="flex gap-1 border-b px-2 pt-2">
        {TABS.map((t, i) => (
          <button
            key={t}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${base}-tab-${t}`}
            aria-selected={tab === t}
            aria-controls={`${base}-panel-${t}`}
            tabIndex={tab === t ? 0 : -1}
            onClick={() => select(t)}
            onKeyDown={(e) => onKey(e, i)}
            className={cn(
              "-mb-px border-b-2 px-3 py-2 text-sm font-medium",
              tab === t
                ? "border-accent text-text"
                : "border-transparent text-muted hover:text-text",
            )}
          >
            {t}
          </button>
        ))}
      </div>
      {TABS.map((t) => (
        <div
          key={t}
          role="tabpanel"
          id={`${base}-panel-${t}`}
          aria-labelledby={`${base}-tab-${t}`}
          hidden={tab !== t}
          className="p-4"
        >
          {seen.has(t) &&
            (t === "Stats" ? (
              <StatsPanel symbol={symbol} />
            ) : t === "Analysts" ? (
              <AnalystsPanel symbol={symbol} />
            ) : t === "Insiders" ? (
              <InsidersPanel symbol={symbol} />
            ) : (
              <EventsPanel events={events} meta={eventsMeta} error={eventsError} />
            ))}
        </div>
      ))}
    </section>
  );
}

function Loading() {
  return (
    <p className="flex items-center gap-2 text-sm text-muted">
      <Loader2 className="size-4 animate-spin" aria-hidden /> Loading…
    </p>
  );
}

function Unavailable({ error }: { error: unknown }) {
  return (
    <p className="flex items-start gap-2 text-sm text-muted">
      <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
      {intelErrorText(error)}
    </p>
  );
}

function Sources({ meta }: { meta?: IntelMeta }) {
  if (!meta) return null;
  const names: Record<string, string> = { sec_edgar: "SEC EDGAR", yahoo_finance: "Yahoo Finance" };
  return (
    <div className="mt-4 space-y-1 text-xs text-muted">
      {meta.sources.length > 0 && (
        <p>
          Source: {meta.sources.map((s) => names[s] ?? s).join(" + ")}
          {meta.stale && " (cached; the source didn't respond)"}
        </p>
      )}
      {meta.warnings.map((w) => (
        <p key={w}>{w}</p>
      ))}
    </div>
  );
}

const money = (n: number | null | undefined) => {
  if (n == null) return "—";
  return `$${formatVolume(n)}`;
};
const ratio = (n: number | null | undefined, digits = 1) => (n == null ? "—" : n.toFixed(digits));
const plainPct = (n: number | null | undefined) => (n == null ? "—" : `${(n * 100).toFixed(1)}%`);

function StatsPanel({ symbol }: { symbol: string }) {
  const q = useOverview(symbol);
  if (q.isPending) return <Loading />;
  if (q.isError) return <Unavailable error={q.error} />;
  const o: StockOverview = q.data;
  const r = o.ratios;
  const stats: [string, string][] = [
    ["Market cap", money(r.market_cap)],
    ["P/E", ratio(r.pe)],
    ["Price / sales", ratio(r.price_to_sales)],
    ["Price / book", ratio(r.price_to_book)],
    ["FCF yield", plainPct(r.fcf_yield)],
    ["Gross margin", plainPct(r.gross_margin)],
    ["Operating margin", plainPct(r.operating_margin)],
    ["Net margin", plainPct(r.net_margin)],
    ["Return on equity", plainPct(r.return_on_equity)],
    ["Debt / equity", ratio(r.debt_to_equity, 2)],
    ["Current ratio", ratio(r.current_ratio, 2)],
    ["Revenue (TTM)", money(o.ttm.revenue)],
    ["Net income (TTM)", money(o.ttm.net_income)],
    ["EPS (TTM)", o.ttm.eps_diluted != null ? `$${o.ttm.eps_diluted.toFixed(2)}` : "—"],
    ["Shares out", o.sharesOutstanding != null ? formatVolume(o.sharesOutstanding) : "—"],
    ["Employees", o.employees != null ? o.employees.toLocaleString("en-US") : "—"],
  ];
  return (
    <div>
      {(o.sector || o.industry) && (
        <p className="mb-2 text-sm">
          {[o.sector, o.industry].filter(Boolean).join(" · ")}
          {o.website && (
            <a
              href={o.website}
              target="_blank"
              rel="noreferrer"
              className="ml-2 inline-flex items-center gap-1 text-accent hover:underline"
            >
              Website <ExternalLink className="size-3" aria-hidden />
            </a>
          )}
        </p>
      )}
      {o.summary && <Summary text={o.summary} />}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3 xl:grid-cols-4">
        {stats.map(([k, v]) => (
          <div key={k}>
            <dt className="text-xs text-muted">{k}</dt>
            <dd className="num font-medium">{v}</dd>
          </div>
        ))}
      </dl>
      {o.priceUsed != null && (
        <p className="mt-3 text-xs text-muted">
          Valuation ratios use ${formatPrice(o.priceUsed)} and the latest SEC filings.
        </p>
      )}
      <Sources meta={o.meta} />
    </div>
  );
}

function Summary({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mb-4 text-sm text-muted">
      <p className={cn(!open && "line-clamp-3")}>{text}</p>
      {text.length > 240 && (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="mt-1 text-xs text-accent hover:underline"
        >
          {open ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}

function AnalystsPanel({ symbol }: { symbol: string }) {
  const q = useAnalysts(symbol);
  if (q.isPending) return <Loading />;
  if (q.isError) return <Unavailable error={q.error} />;
  const a: StockAnalysts = q.data;
  const t = a.targets;
  const rec = a.recommendations[0];
  const total = rec ? rec.strongBuy + rec.buy + rec.hold + rec.sell + rec.strongSell : 0;
  return (
    <div className="space-y-5">
      {t?.low != null && t.high != null && t.high > t.low && (
        <div>
          <h3 className="mb-2 text-xs font-medium text-muted">12-month price targets</h3>
          <TargetBar low={t.low} high={t.high} mean={t.mean ?? null} current={t.current ?? null} />
          <p className="mt-2 text-sm">
            Mean ${formatPrice(t.mean)}{" "}
            <span className={trendClass(t.upside)}>({formatPct(t.upside, 1)} vs now)</span>
          </p>
        </div>
      )}
      {rec && total > 0 && (
        <div>
          <h3 className="mb-2 text-xs font-medium text-muted">
            Ratings this month ({total} analysts)
          </h3>
          <div className="flex h-3 overflow-hidden rounded-full" aria-hidden>
            {(
              [
                [rec.strongBuy, "bg-up"],
                [rec.buy, "bg-up/60"],
                [rec.hold, "bg-muted/40"],
                [rec.sell, "bg-down/60"],
                [rec.strongSell, "bg-down"],
              ] as const
            ).map(([n, cls], i) =>
              n > 0 ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: fixed five segments
                <div key={i} className={cls} style={{ width: `${(n / total) * 100}%` }} />
              ) : null,
            )}
          </div>
          <p className="mt-1 text-xs text-muted">
            Strong buy {rec.strongBuy} · Buy {rec.buy} · Hold {rec.hold} · Sell {rec.sell} · Strong
            sell {rec.strongSell}
          </p>
        </div>
      )}
      <div>
        <h3 className="mb-2 text-xs font-medium text-muted">
          Recent rating changes · net {a.netUpgrades90d >= 0 ? "+" : ""}
          {a.netUpgrades90d} upgrades in 90 days
        </h3>
        {a.changes.length === 0 ? (
          <p className="text-sm text-muted">None reported.</p>
        ) : (
          <ul className="divide-y text-sm">
            {a.changes.slice(0, 12).map((c) => (
              <li key={`${c.date}-${c.firm}`} className="flex flex-wrap gap-x-2 py-1.5">
                <span className="num w-20 text-muted">{c.date.slice(0, 10)}</span>
                <span className="font-medium">{c.firm}</span>
                <span
                  className={cn(
                    c.action === "up"
                      ? "text-up"
                      : c.action === "down"
                        ? "text-down"
                        : "text-muted",
                  )}
                >
                  {c.action === "up" || c.action === "down"
                    ? `${c.from ?? "?"} → ${c.to ?? "?"}`
                    : (c.to ?? c.action ?? "")}
                </span>
                {c.target != null && (
                  <span className="num ml-auto text-muted">PT ${c.target.toFixed(0)}</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <Sources meta={a.meta} />
    </div>
  );
}

function TargetBar({
  low,
  high,
  mean,
  current,
}: {
  low: number;
  high: number;
  mean: number | null;
  current: number | null;
}) {
  const lo = Math.min(low, current ?? low);
  const hi = Math.max(high, current ?? high);
  const pos = (v: number) => `${((v - lo) / (hi - lo)) * 100}%`;
  return (
    <div>
      <div className="relative h-2 rounded-full bg-surface-2">
        <div
          className="absolute inset-y-0 rounded-full bg-accent/25"
          style={{ left: pos(low), right: `calc(100% - ${pos(high)})` }}
        />
        {mean != null && (
          <div
            className="absolute -top-1 h-4 w-0.5 bg-accent"
            style={{ left: pos(mean) }}
            title={`Mean $${formatPrice(mean)}`}
          />
        )}
        {current != null && (
          <div
            className="absolute -top-1 size-4 -translate-x-1/2 rounded-full border-2 border-surface bg-text"
            style={{ left: pos(current) }}
            title={`Now $${formatPrice(current)}`}
          />
        )}
      </div>
      <div className="num mt-1 flex justify-between text-xs text-muted">
        <span>Low ${formatPrice(low)}</span>
        <span>High ${formatPrice(high)}</span>
      </div>
    </div>
  );
}

function InsidersPanel({ symbol }: { symbol: string }) {
  const q = useInsiders(symbol);
  if (q.isPending) return <Loading />;
  if (q.isError) return <Unavailable error={q.error} />;
  const d = q.data;
  const trades = d.trades.filter((t) => t.side !== "other");
  return (
    <div className="space-y-4">
      {d.summary.length > 0 && (
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          {d.summary.map((s) => (
            <div key={s.days} className="rounded-lg bg-surface-2 px-3 py-2">
              <dt className="text-xs text-muted">Net, last {s.days} days</dt>
              <dd className={cn("num font-medium", trendClass(s.netValue))}>
                {s.netValue < 0 ? "−" : "+"}
                {money(Math.abs(s.netValue))}
              </dd>
              <dd className="text-xs text-muted">
                {s.distinctBuyers} buying · {s.distinctSellers} selling
                {s.plannedSellValue > 0 && ` · ${money(s.plannedSellValue)} planned sales`}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {trades.length === 0 ? (
        <p className="text-sm text-muted">No open-market insider trades in the past year.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Open-market insider trades</caption>
            <thead className="text-left text-xs text-muted">
              <tr>
                <th className="py-1 pr-3 font-medium">Date</th>
                <th className="py-1 pr-3 font-medium">Insider</th>
                <th className="py-1 pr-3 font-medium">Trade</th>
                <th className="py-1 pr-3 text-right font-medium">Shares</th>
                <th className="py-1 pr-3 text-right font-medium">Price</th>
                <th className="py-1 text-right font-medium">Value</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {trades.slice(0, 40).map((t) => (
                <tr key={`${t.url}-${t.date}-${t.shares}`}>
                  <td className="num py-1.5 pr-3 whitespace-nowrap text-muted">{t.date}</td>
                  <td className="py-1.5 pr-3">
                    <a href={t.url} target="_blank" rel="noreferrer" className="hover:underline">
                      {t.name}
                    </a>
                    {t.roles.length > 0 && (
                      <span className="block text-xs text-muted">{t.roles.join(", ")}</span>
                    )}
                  </td>
                  <td className={cn("py-1.5 pr-3", t.side === "buy" ? "text-up" : "text-down")}>
                    {t.side === "buy" ? "Buy" : "Sell"}
                    {t.plan && (
                      <span
                        className="ml-1 rounded bg-surface-2 px-1 text-[0.65rem] text-muted"
                        title="Pre-scheduled under a 10b5-1 trading plan"
                      >
                        plan
                      </span>
                    )}
                  </td>
                  <td className="num py-1.5 pr-3 text-right">{formatVolume(t.shares)}</td>
                  <td className="num py-1.5 pr-3 text-right">
                    {t.price != null ? `$${formatPrice(t.price)}` : "—"}
                  </td>
                  <td className="num py-1.5 text-right">{money(t.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Sources meta={d.meta} />
    </div>
  );
}

const KIND_LABEL: Record<ChartEvent["kind"], string> = {
  earnings: "Earnings",
  dividend: "Dividend",
  split: "Split",
  analyst_up: "Upgrade",
  analyst_down: "Downgrade",
  analyst_other: "Analyst",
  insider_buy: "Insider buy",
  insider_sell: "Insider sell",
};

export function EventList({ events, empty }: { events: ChartEvent[]; empty: ReactNode }) {
  if (events.length === 0) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <ul className="divide-y text-sm">
      {events.map((e, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: events have no id and can repeat
        <li key={i} className="flex gap-3 py-1.5">
          <span className="num w-20 shrink-0 text-muted">{e.date}</span>
          <span className="w-20 shrink-0 text-xs leading-5 text-muted">{KIND_LABEL[e.kind]}</span>
          <span className="min-w-0">
            {e.url ? (
              <a href={e.url} target="_blank" rel="noreferrer" className="hover:underline">
                {e.title}
              </a>
            ) : (
              e.title
            )}
            {e.detail && <span className="block text-xs text-muted">{e.detail}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

function EventsPanel({
  events,
  meta,
  error,
}: {
  events: ChartEvent[];
  meta?: IntelMeta;
  error?: unknown;
}) {
  if (error) return <Unavailable error={error} />;
  const upcoming = events.filter((e) => e.upcoming);
  const past = events
    .filter(
      (e) => !e.upcoming && (e.kind === "earnings" || e.kind === "dividend" || e.kind === "split"),
    )
    .reverse();
  return (
    <div className="space-y-4">
      <div>
        <h3 className="mb-1 text-xs font-medium text-muted">Upcoming</h3>
        <EventList events={upcoming} empty="Nothing scheduled that we know of." />
      </div>
      <div>
        <h3 className="mb-1 text-xs font-medium text-muted">Past earnings, dividends and splits</h3>
        <EventList events={past.slice(0, 20)} empty="None in the chart's range." />
      </div>
      <Sources meta={meta} />
    </div>
  );
}
