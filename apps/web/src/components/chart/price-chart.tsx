"use client";

import { type Bar, nyOffsetMs, type Timeframe } from "@trading/shared";
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  createChart,
  HistogramSeries,
  type IChartApi,
  type ISeriesApi,
  LineStyle,
  type MouseEventParams,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { formatPrice, formatVolume, trendClass } from "@/lib/format";

export type ChartStyle = "area" | "candles";

export interface ChartLine {
  price: number;
  label: string;
  tone: "up" | "down" | "neutral";
}

interface Palette {
  text: string;
  muted: string;
  border: string;
  up: string;
  down: string;
  surface: string;
}

function readPalette(): Palette {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    text: v("--text", "#0f172a"),
    muted: v("--muted", "#64748b"),
    border: v("--border", "#e2e5ea"),
    up: v("--up", "#16a34a"),
    down: v("--down", "#dc2626"),
    surface: v("--surface", "#ffffff"),
  };
}

/** `#rrggbb` (or `#rgb`) → rgba() with alpha; other formats are returned unchanged. */
function withAlpha(color: string, alpha: number): string {
  const hex = color.replace("#", "");
  if (!/^[0-9a-f]{3}([0-9a-f]{3})?$/i.test(hex)) return color;
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
  const n = Number.parseInt(full, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/**
 * lightweight-charts renders timestamps as UTC. Shifting each bar by the New York offset makes
 * the axis and crosshair show exchange time (09:30 is 09:30 for every viewer).
 */
const toChartTime = (t: number) => (t + nyOffsetMs(t * 1000) / 1000) as UTCTimestamp;

const isIntraday = (tf: Timeframe) => tf !== "1Day" && tf !== "1Week";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function formatChartTime(time: Time, intraday: boolean): string {
  if (typeof time !== "number") return String(time);
  const d = new Date(time * 1000);
  const date = `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
  if (!intraday) return date;
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${date} ${hh}:${mm} ET`;
}

interface Hover {
  time: Time;
  bar: Bar;
}

export function PriceChart({
  bars,
  timeframe,
  style,
  className,
  lines = [],
}: {
  bars: Bar[];
  timeframe: Timeframe;
  style: ChartStyle;
  className?: string;
  /** Horizontal lines for working orders (limits, stops, exits). */
  lines?: ChartLine[];
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const priceRef = useRef<ISeriesApi<"Area"> | ISeriesApi<"Candlestick"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const barsByTime = useRef(new Map<number, Bar>());
  const [hover, setHover] = useState<Hover | null>(null);
  const [themeTick, setThemeTick] = useState(0);
  const intraday = isIntraday(timeframe);

  // Re-read colours when the theme, palette or accent changes on <html>.
  useEffect(() => {
    const obs = new MutationObserver(() => setThemeTick((n) => n + 1));
    obs.observe(document.documentElement, { attributes: true });
    return () => obs.disconnect();
  }, []);

  // Create the chart once.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        attributionLogo: true,
      },
      crosshair: { mode: CrosshairMode.Magnet },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, rightOffset: 2 },
      handleScale: { axisPressedMouseMove: { time: true, price: false } },
    });
    chartRef.current = chart;

    const onMove = (param: MouseEventParams) => {
      if (param.time == null || !param.point) return setHover(null);
      const bar = barsByTime.current.get(param.time as number);
      setHover(bar ? { time: param.time, bar } : null);
    };
    chart.subscribeCrosshairMove(onMove);
    return () => {
      chart.unsubscribeCrosshairMove(onMove);
      chart.remove();
      chartRef.current = null;
      priceRef.current = null;
      volumeRef.current = null;
    };
  }, []);

  // (Re)build series when the style, data or theme changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: themeTick forces a colour refresh
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const p = readPalette();

    chart.applyOptions({
      layout: { textColor: p.muted, fontFamily: "var(--font-inter), system-ui, sans-serif" },
      grid: {
        vertLines: { color: withAlpha(p.border, 0.5) },
        horzLines: { color: withAlpha(p.border, 0.5) },
      },
      crosshair: {
        vertLine: { labelBackgroundColor: p.text },
        horzLine: { labelBackgroundColor: p.text },
      },
      localization: { timeFormatter: (t: Time) => formatChartTime(t, intraday) },
      timeScale: { timeVisible: intraday, secondsVisible: false },
    });

    if (priceRef.current) chart.removeSeries(priceRef.current);
    if (volumeRef.current) chart.removeSeries(volumeRef.current);

    const first = bars[0];
    const last = bars.at(-1);
    const rising = !first || !last || last.c >= first.o;
    const lineColor = rising ? p.up : p.down;

    const volume = chart.addSeries(HistogramSeries, {
      priceScaleId: "volume",
      priceFormat: { type: "volume" },
      lastValueVisible: false,
      priceLineVisible: false,
    });
    chart.priceScale("volume").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    volume.setData(
      bars.map((b) => ({
        time: toChartTime(b.t),
        value: b.v,
        color: withAlpha(b.c >= b.o ? p.up : p.down, 0.35),
      })),
    );

    let price: ISeriesApi<"Area"> | ISeriesApi<"Candlestick">;
    if (style === "candles") {
      const s = chart.addSeries(CandlestickSeries, {
        upColor: p.up,
        downColor: p.down,
        wickUpColor: p.up,
        wickDownColor: p.down,
        borderVisible: false,
      });
      s.setData(
        bars.map((b) => ({ time: toChartTime(b.t), open: b.o, high: b.h, low: b.l, close: b.c })),
      );
      price = s;
    } else {
      const s = chart.addSeries(AreaSeries, {
        lineColor,
        topColor: withAlpha(lineColor, 0.28),
        bottomColor: withAlpha(lineColor, 0),
        lineWidth: 2,
      });
      s.setData(bars.map((b) => ({ time: toChartTime(b.t), value: b.c })));
      price = s;
    }
    chart.priceScale("right").applyOptions({ scaleMargins: { top: 0.08, bottom: 0.22 } });
    for (const line of lines) {
      price.createPriceLine({
        price: line.price,
        title: line.label,
        color: line.tone === "up" ? p.up : line.tone === "down" ? p.down : p.text,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
      });
    }

    priceRef.current = price;
    volumeRef.current = volume;
    barsByTime.current = new Map(bars.map((b) => [toChartTime(b.t), b]));
    chart.timeScale().fitContent();
  }, [bars, style, intraday, themeTick, lines]);

  const shown = hover?.bar ?? bars.at(-1);

  return (
    <div className={cn("relative", className)}>
      {shown && (
        <div
          className="num pointer-events-none absolute top-1 left-2 z-10 flex flex-wrap gap-x-3 text-xs text-muted"
          aria-hidden
        >
          {hover && <span className="text-text">{formatChartTime(hover.time, intraday)}</span>}
          <span>
            O <span className="text-text">{formatPrice(shown.o)}</span>
          </span>
          <span>
            H <span className="text-text">{formatPrice(shown.h)}</span>
          </span>
          <span>
            L <span className="text-text">{formatPrice(shown.l)}</span>
          </span>
          <span>
            C <span className={trendClass(shown.c - shown.o)}>{formatPrice(shown.c)}</span>
          </span>
          <span>
            Vol <span className="text-text">{formatVolume(shown.v)}</span>
          </span>
        </div>
      )}
      <div ref={containerRef} className="h-full w-full" />
    </div>
  );
}
