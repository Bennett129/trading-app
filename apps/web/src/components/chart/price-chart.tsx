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
  type IPriceLine,
  type ISeriesApi,
  LineSeries,
  LineStyle,
  type MouseEventParams,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { formatPrice, formatVolume, trendClass } from "@/lib/format";

export type ChartStyle = "area" | "candles";
export type DrawTool = "alert" | "trendline";

export interface ChartLine {
  id: string;
  label: string;
  tone: "up" | "down" | "neutral" | "accent";
  /** Horizontal line. */
  price?: number;
  /** Trendline through two points (t in Unix seconds). */
  anchors?: { t: number; price: number }[];
  draggable?: boolean;
}

export type DrawnShape =
  | { kind: "price"; price: number }
  | { kind: "trendline"; anchors: { t: number; price: number }[] };

interface Palette {
  text: string;
  muted: string;
  border: string;
  up: string;
  down: string;
  accent: string;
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
    accent: v("--accent", "#6366f1"),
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

/** Same formula as the server's lineValueAt: extended through both anchors in calendar time. */
function trendValue(anchors: { t: number; price: number }[], t: number): number | null {
  const [p, q] = anchors;
  if (!p || !q || p.t === q.t) return null;
  return p.price + ((q.price - p.price) / (q.t - p.t)) * (t - p.t);
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const HIT_PX = 6;

interface Hover {
  time: Time;
  bar: Bar;
}

interface Drag {
  line: ChartLine;
  startY: number;
  startPrice: number;
  moved: boolean;
}

export function PriceChart({
  bars,
  timeframe,
  style,
  className,
  lines = [],
  tool = null,
  onDraw,
  onLineMove,
}: {
  bars: Bar[];
  timeframe: Timeframe;
  style: ChartStyle;
  className?: string;
  /** Orders and alerts drawn over the price. */
  lines?: ChartLine[];
  /** Active drawing tool: the next click(s) create a shape instead of panning. */
  tool?: DrawTool | null;
  onDraw?: (shape: DrawnShape) => void;
  /** A draggable line was dropped: new price for horizontal lines, price shift for trendlines. */
  onLineMove?: (line: ChartLine, value: number) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const priceRef = useRef<ISeriesApi<"Area"> | ISeriesApi<"Candlestick"> | null>(null);
  const volumeRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const priceLinesRef = useRef(new Map<string, IPriceLine>());
  const trendSeriesRef = useRef(new Map<string, ISeriesApi<"Line">>());
  const barsRef = useRef<Bar[]>(bars);
  const linesRef = useRef(lines);
  const toolRef = useRef(tool);
  const callbacks = useRef({ onDraw, onLineMove });
  const barsByTime = useRef(new Map<number, Bar>());
  const dragRef = useRef<Drag | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const [themeTick, setThemeTick] = useState(0);
  const [seriesVersion, setSeriesVersion] = useState(0);
  const [pendingAnchor, setPendingAnchor] = useState<{ t: number; price: number } | null>(null);
  const [cursor, setCursor] = useState<"default" | "crosshair" | "ns-resize" | "grabbing">(
    "default",
  );
  const intraday = isIntraday(timeframe);

  barsRef.current = bars;
  linesRef.current = lines;
  toolRef.current = tool;
  callbacks.current = { onDraw, onLineMove };

  // Leaving a tool drops a half-drawn trendline.
  useEffect(() => {
    if (tool !== "trendline") setPendingAnchor(null);
  }, [tool]);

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
      timeScale: { borderVisible: false, rightOffset: 4 },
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
      priceLinesRef.current.clear();
      trendSeriesRef.current.clear();
    };
  }, []);

  // (Re)build the price and volume series when the data, style or theme changes.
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

    for (const s of trendSeriesRef.current.values()) chart.removeSeries(s);
    trendSeriesRef.current.clear();
    priceLinesRef.current.clear();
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

    priceRef.current = price;
    volumeRef.current = volume;
    barsByTime.current = new Map(bars.map((b) => [toChartTime(b.t), b]));
    chart.timeScale().fitContent();
    setSeriesVersion((v) => v + 1);
  }, [bars, style, intraday, themeTick]);

  // Draw order and alert lines. Separate from the series so moving a line keeps the zoom.
  // biome-ignore lint/correctness/useExhaustiveDependencies: seriesVersion re-draws after a rebuild
  useEffect(() => {
    const chart = chartRef.current;
    const price = priceRef.current;
    if (!chart || !price) return;
    const p = readPalette();
    const colour = (tone: ChartLine["tone"]) =>
      tone === "up" ? p.up : tone === "down" ? p.down : tone === "accent" ? p.accent : p.text;

    for (const handle of priceLinesRef.current.values()) price.removePriceLine(handle);
    priceLinesRef.current.clear();
    for (const s of trendSeriesRef.current.values()) chart.removeSeries(s);
    trendSeriesRef.current.clear();

    for (const line of lines) {
      if (line.price != null) {
        priceLinesRef.current.set(
          line.id,
          price.createPriceLine({
            price: line.price,
            title: line.label,
            color: colour(line.tone),
            lineWidth: line.draggable ? 2 : 1,
            lineStyle: line.tone === "accent" ? LineStyle.Solid : LineStyle.Dashed,
            axisLabelVisible: true,
          }),
        );
      } else if (line.anchors) {
        const s = chart.addSeries(LineSeries, {
          color: colour(line.tone),
          lineWidth: 2,
          lineStyle: LineStyle.Dashed,
          title: line.label,
          priceLineVisible: false,
          lastValueVisible: true,
          crosshairMarkerVisible: false,
        });
        s.setData(trendPoints(line.anchors, barsRef.current));
        trendSeriesRef.current.set(line.id, s);
      }
    }
  }, [lines, seriesVersion]);

  // Drawing and dragging. Listeners run in the capture phase so a grab doesn't also pan the chart.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const xToTime = (x: number): number | null => {
      const chart = chartRef.current;
      const data = barsRef.current;
      const logical = chart?.timeScale().coordinateToLogical(x);
      if (logical == null || data.length === 0) return null;
      const i = Math.round(logical);
      const lastBar = data[data.length - 1] as Bar;
      if (i >= 0 && i < data.length) return (data[i] as Bar).t;
      const step = data.length > 1 ? lastBar.t - (data[data.length - 2] as Bar).t : 60;
      return i < 0 ? (data[0] as Bar).t + i * step : lastBar.t + (i - (data.length - 1)) * step;
    };
    const point = (e: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };
    const lineY = (line: ChartLine, x: number): number | null => {
      const series = priceRef.current;
      if (!series) return null;
      if (line.price != null) return series.priceToCoordinate(line.price);
      const t = xToTime(x);
      const v = t != null && line.anchors ? trendValue(line.anchors, t) : null;
      return v == null ? null : series.priceToCoordinate(v);
    };
    const hit = (x: number, y: number) =>
      linesRef.current.find((l) => {
        if (!l.draggable) return false;
        const ly = lineY(l, x);
        return ly != null && Math.abs(ly - y) <= HIT_PX;
      });
    const setScroll = (on: boolean) =>
      chartRef.current?.applyOptions({ handleScroll: on, handleScale: on });

    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const series = priceRef.current;
      if (!series) return;
      const { x, y } = point(e);
      const priceAt = series.coordinateToPrice(y);
      const tool = toolRef.current;
      if (tool && priceAt != null) {
        e.stopPropagation();
        e.preventDefault();
        if (tool === "alert") {
          callbacks.current.onDraw?.({ kind: "price", price: round2(priceAt) });
          return;
        }
        const t = xToTime(x);
        if (t == null) return;
        setPendingAnchor((prev) => {
          if (!prev) return { t, price: round2(priceAt) };
          if (prev.t !== t) {
            callbacks.current.onDraw?.({
              kind: "trendline",
              anchors: [prev, { t, price: round2(priceAt) }].sort((a, b) => a.t - b.t),
            });
          }
          return null;
        });
        return;
      }
      const line = hit(x, y);
      if (!line || priceAt == null) return;
      e.stopPropagation();
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      setScroll(false);
      setCursor("grabbing");
      dragRef.current = { line, startY: y, startPrice: priceAt, moved: false };
    };

    const move = (e: PointerEvent) => {
      const { x, y } = point(e);
      const drag = dragRef.current;
      const series = priceRef.current;
      if (!drag || !series) {
        if (toolRef.current) setCursor("crosshair");
        else setCursor(hit(x, y) ? "ns-resize" : "default");
        return;
      }
      e.stopPropagation();
      if (Math.abs(y - drag.startY) > 2) drag.moved = true;
      const now = series.coordinateToPrice(y);
      if (now == null) return;
      // Live preview while dragging.
      if (drag.line.price != null) {
        priceLinesRef.current.get(drag.line.id)?.applyOptions({ price: round2(now) });
      } else if (drag.line.anchors) {
        const delta = now - drag.startPrice;
        trendSeriesRef.current.get(drag.line.id)?.setData(
          trendPoints(
            drag.line.anchors.map((a) => ({ ...a, price: a.price + delta })),
            barsRef.current,
          ),
        );
      }
    };

    const up = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      setScroll(true);
      setCursor("default");
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      const now = priceRef.current?.coordinateToPrice(point(e).y);
      if (!drag.moved || now == null) return;
      const value = drag.line.price != null ? round2(now) : round2(now - drag.startPrice);
      if (value !== 0 && (drag.line.price == null || value > 0))
        callbacks.current.onLineMove?.(drag.line, value);
    };

    el.addEventListener("pointerdown", down, { capture: true });
    el.addEventListener("pointermove", move, { capture: true });
    el.addEventListener("pointerup", up, { capture: true });
    el.addEventListener("pointercancel", up, { capture: true });
    return () => {
      el.removeEventListener("pointerdown", down, { capture: true });
      el.removeEventListener("pointermove", move, { capture: true });
      el.removeEventListener("pointerup", up, { capture: true });
      el.removeEventListener("pointercancel", up, { capture: true });
    };
  }, []);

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
      {tool && (
        <p
          role="status"
          className="pointer-events-none absolute bottom-8 left-1/2 z-10 -translate-x-1/2 rounded-full bg-text px-3 py-1 text-xs text-bg shadow"
        >
          {tool === "alert"
            ? "Click the chart to set an alert at that price · Esc to cancel"
            : pendingAnchor
              ? "Click the second point of the trendline"
              : "Click the first point of the trendline · Esc to cancel"}
        </p>
      )}
      <div ref={containerRef} className="h-full w-full" style={{ cursor }} />
    </div>
  );
}

/** Trendline points at each bar time from its first anchor, plus any anchors to the right. */
function trendPoints(anchors: { t: number; price: number }[], bars: Bar[]) {
  const start = Math.min(...anchors.map((a) => a.t));
  const times = new Set<number>();
  for (const b of bars) if (b.t >= start) times.add(b.t);
  for (const a of anchors) times.add(a.t);
  return [...times]
    .sort((a, b) => a - b)
    .map((t) => ({ time: toChartTime(t), value: trendValue(anchors, t) ?? 0 }))
    .filter((pt, i, arr) => i === 0 || pt.time !== arr[i - 1]?.time);
}
