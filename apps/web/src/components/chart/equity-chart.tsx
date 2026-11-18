"use client";

import { nyOffsetMs } from "@trading/shared";
import {
  AreaSeries,
  ColorType,
  createChart,
  type IChartApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useRef, useState } from "react";

const css = (name: string, fallback: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

function withAlpha(hex: string, a: number) {
  const h = hex.replace("#", "");
  if (!/^[0-9a-f]{6}$/i.test(h)) return hex;
  const n = Number.parseInt(h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

/** Account value over time. Coloured by whether it's above the first point of the range. */
export function EquityChart({
  points,
  intraday,
  className,
}: {
  points: { t: number; equity: number }[];
  intraday: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const [themeTick, setThemeTick] = useState(0);

  useEffect(() => {
    const obs = new MutationObserver(() => setThemeTick((n) => n + 1));
    obs.observe(document.documentElement, { attributes: true });
    return () => obs.disconnect();
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: themeTick forces a colour refresh
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: css("--muted", "#64748b"),
        attributionLogo: true,
      },
      grid: {
        vertLines: { visible: false },
        horzLines: { color: withAlpha(css("--border", "#e2e5ea"), 0.6) },
      },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, timeVisible: intraday, secondsVisible: false },
      handleScroll: false,
      handleScale: false,
    });
    chartRef.current = chart;
    // Dedupe and sort: lightweight-charts needs strictly increasing times.
    const seen = new Map<number, number>();
    for (const p of points) seen.set(p.t + nyOffsetMs(p.t * 1000) / 1000, p.equity);
    const data = [...seen.entries()].sort((a, b) => a[0] - b[0]);
    const first = data[0]?.[1] ?? 0;
    const last = data.at(-1)?.[1] ?? 0;
    const color = last >= first ? css("--up", "#16a34a") : css("--down", "#dc2626");
    const series = chart.addSeries(AreaSeries, {
      lineColor: color,
      topColor: withAlpha(color, 0.25),
      bottomColor: withAlpha(color, 0),
      lineWidth: 2,
      priceFormat: { type: "price", precision: 2, minMove: 0.01 },
    });
    series.setData(data.map(([t, v]) => ({ time: t as UTCTimestamp, value: v })));
    chart.timeScale().fitContent();
    return () => {
      chart.remove();
      chartRef.current = null;
    };
  }, [points, intraday, themeTick]);

  return <div ref={ref} className={className} />;
}
