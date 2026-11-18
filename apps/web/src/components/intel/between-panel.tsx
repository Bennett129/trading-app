"use client";

import type { Bar, ChartEvent, Fill } from "@trading/shared";
import { cn } from "@/lib/cn";
import { formatPct, formatPrice, trendClass } from "@/lib/format";
import { EventList } from "./company-panels";

/** Return, drawdown, range and everything that happened between the first and last bar shown. */
export function BetweenPanel({
  bars,
  events,
  fills,
  label,
}: {
  bars: Bar[];
  events: ChartEvent[];
  fills: Fill[];
  label: string;
}) {
  const first = bars[0];
  const last = bars.at(-1);
  if (!first || !last) return null;

  let peak = first.h;
  let maxDd = 0;
  let high = first.h;
  let low = first.l;
  for (const b of bars) {
    peak = Math.max(peak, b.h);
    maxDd = Math.min(maxDd, b.l / peak - 1);
    high = Math.max(high, b.h);
    low = Math.min(low, b.l);
  }
  const ret = last.c / first.o - 1;
  const startMs = first.t * 1000;
  const endMs = (last.t + 86_400) * 1000;
  const inRange = events.filter((e) => !e.upcoming);
  const myFills = fills.filter((f) => {
    const t = Date.parse(f.createdAt);
    return t >= startMs && t <= endMs;
  });

  return (
    <section aria-label="Selected range summary" className="rounded-xl border bg-surface p-4">
      <h2 className="mb-3 text-sm font-semibold">
        Between <span className="font-normal text-muted">({label})</span>
      </h2>
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <Item label="Return" value={formatPct(ret)} className={trendClass(ret)} />
        <Item label="Max drawdown" value={formatPct(maxDd)} className={trendClass(maxDd)} />
        <Item label="High" value={`$${formatPrice(high)}`} />
        <Item label="Low" value={`$${formatPrice(low)}`} />
      </dl>
      {(inRange.length > 0 || myFills.length > 0) && (
        <div className="mt-4 max-h-72 overflow-y-auto">
          {myFills.length > 0 && (
            <p className="mb-2 text-sm">
              You traded {myFills.length} time{myFills.length === 1 ? "" : "s"} in this range.
            </p>
          )}
          <EventList events={[...inRange].reverse()} empty="" />
        </div>
      )}
    </section>
  );
}

function Item({ label, value, className }: { label: string; value: string; className?: string }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={cn("num font-medium", className)}>{value}</dd>
    </div>
  );
}
