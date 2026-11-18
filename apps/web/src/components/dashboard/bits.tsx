"use client";

import { Info, Loader2 } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { formatPct, formatPrice, trendClass } from "@/lib/format";

/** Tiny SVG line of recent closes; colour follows first → last. */
export function Sparkline({
  values,
  className,
  width = 72,
  height = 24,
}: {
  values: number[] | undefined;
  className?: string;
  width?: number;
  height?: number;
}) {
  if (!values || values.length < 2) {
    return <span className={cn("inline-block", className)} style={{ width, height }} />;
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * width;
      const y = height - 2 - ((v - min) / span) * (height - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const up = (values.at(-1) ?? 0) >= (values[0] ?? 0);
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={cn(up ? "text-up" : "text-down", className)}
      aria-hidden
    >
      <polyline
        points={pts}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function SymbolLink({ symbol, className }: { symbol: string; className?: string }) {
  return (
    <Link
      href={`/stocks/${encodeURIComponent(symbol)}`}
      className={cn("font-mono font-semibold hover:text-accent", className)}
    >
      {symbol}
    </Link>
  );
}

export function PriceChange({
  price,
  pct,
  className,
}: {
  price: number | null | undefined;
  pct: number | null | undefined;
  className?: string;
}) {
  return (
    <span className={cn("num text-right", className)}>
      <span className="block">{price != null ? formatPrice(price) : "—"}</span>
      <span className={cn("block text-xs", trendClass(pct))}>{formatPct(pct)}</span>
    </span>
  );
}

export function WidgetMessage({ children, loading }: { children: ReactNode; loading?: boolean }) {
  return (
    <div className="flex h-full min-h-24 items-center justify-center gap-2 p-4 text-center text-sm text-muted">
      {loading ? (
        <Loader2 className="size-4 animate-spin" aria-hidden />
      ) : (
        <Info className="size-4 shrink-0" aria-hidden />
      )}
      <span>{children}</span>
    </div>
  );
}

/** Background tint for a daily % change, for tiles and heatmaps. */
export function changeTint(pct: number | null | undefined): React.CSSProperties {
  if (pct == null || !Number.isFinite(pct)) return {};
  const strength = Math.min(1, Math.abs(pct) / 0.04); // 4% = full colour
  const alpha = Math.round((0.12 + 0.6 * strength) * 100);
  return {
    backgroundColor: `color-mix(in oklab, var(${pct >= 0 ? "--up" : "--down"}) ${alpha}%, var(--surface))`,
  };
}
