"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import {
  type Asset,
  formatUsd,
  ORDER_TYPE_LABEL,
  ORDER_TYPES,
  type Order,
  type OrderSide,
  type OrderType,
  orderPreviewSchema,
  orderSchema,
  type PlaceOrder,
  type TimeInForce,
} from "@trading/shared";
import { AlertTriangle, CheckCircle2, Info, Loader2 } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { sendJson } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatPrice } from "@/lib/format";
import { useInvalidateTrading, usePortfolio } from "@/lib/trading";

type AmountMode = "shares" | "dollars";

const trimZeros = (s: string) => (s.includes(".") ? s.replace(/\.?0+$/, "") : s);
const isPositiveDecimal = (s: string) => /^\d*\.?\d+$/.test(s.trim()) && Number(s) > 0;

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

function Segment<T extends string>({
  label,
  value,
  options,
  onChange,
  tone,
}: {
  label: string;
  value: T;
  options: { id: T; label: string }[];
  onChange: (v: T) => void;
  tone?: (v: T) => string;
}) {
  const name = useId();
  return (
    <fieldset className="grid auto-cols-fr grid-flow-col rounded-lg bg-surface-2 p-1">
      <legend className="sr-only">{label}</legend>
      {options.map((o) => (
        <label key={o.id} className="cursor-pointer">
          <input
            type="radio"
            name={name}
            className="peer sr-only"
            checked={value === o.id}
            onChange={() => onChange(o.id)}
          />
          <span
            className={cn(
              "block rounded-md py-1.5 text-center text-sm font-medium transition-colors",
              "peer-focus-visible:outline-2 peer-focus-visible:outline-accent",
              value === o.id
                ? cn("bg-surface shadow-sm", tone?.(o.id) ?? "text-text")
                : "text-muted hover:text-text",
            )}
          >
            {o.label}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function Field({
  label,
  id,
  prefix,
  hint,
  ...input
}: {
  label: string;
  id: string;
  prefix?: string;
  hint?: string;
} & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-muted">
        {label}
      </label>
      <div className="relative">
        {prefix && (
          <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted">
            {prefix}
          </span>
        )}
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          {...input}
          className={cn(
            "num h-10 w-full rounded-lg border bg-surface-2 pr-3 text-sm focus:bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            prefix ? "pl-7" : "pl-3",
          )}
        />
      </div>
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </div>
  );
}

type TrailMode = "percent" | "dollars";

const TYPE_HINT: Record<OrderType, string> = {
  market: "Fills right away at the best available price.",
  limit: "Fills only at your price or better.",
  stop: "Becomes a market order once the price reaches the stop.",
  stop_limit: "Becomes a limit order once the price reaches the stop.",
  trailing_stop: "A stop that follows the price by a fixed distance.",
};

/** One sentence describing the order, for the review step. */
function describe(o: PlaceOrder, symbol: string): string {
  const amount = o.notional
    ? `$${o.notional} of`
    : `${trimZeros(o.qty ?? "0")} ${o.qty === "1" ? "share" : "shares"} of`;
  const verb = o.side === "buy" ? "Buy" : "Sell";
  if (o.orderClass === "oco") {
    return `Sell ${amount} ${symbol} at $${o.takeProfit?.limitPrice} (take-profit) or if it falls to $${o.stopLoss?.stopPrice} (stop-loss), whichever comes first.`;
  }
  const how: Record<OrderType, string> = {
    market: "at market",
    limit: `with a limit of $${o.limitPrice}`,
    stop: `if the price reaches $${o.stopPrice}`,
    stop_limit: `if the price reaches $${o.stopPrice}, with a limit of $${o.limitPrice}`,
    trailing_stop: `with a trailing stop ${o.trailPercent ? `${o.trailPercent}%` : `$${o.trailPrice}`} ${o.side === "sell" ? "below the high" : "above the low"}`,
  };
  const tif = o.type === "market" ? "" : o.tif === "gtc" ? ", until cancelled" : ", today only";
  const exits =
    o.orderClass === "bracket"
      ? ` Then sell at $${o.takeProfit?.limitPrice} to take profit or $${o.stopLoss?.stopPrice} to limit the loss.`
      : "";
  return `${verb} ${amount} ${symbol} ${how[o.type]}${tif}.${exits}`;
}

export function OrderTicket({ asset, lastPrice }: { asset: Asset; lastPrice: number | null }) {
  const ids = {
    amount: useId(),
    type: useId(),
    limit: useId(),
    stop: useId(),
    trail: useId(),
    tif: useId(),
    exits: useId(),
    tp: useId(),
    sl: useId(),
  };
  const [side, setSide] = useState<OrderSide>("buy");
  const [type, setType] = useState<OrderType>("market");
  const [mode, setMode] = useState<AmountMode>("shares");
  const [amount, setAmount] = useState("");
  const [limit, setLimit] = useState("");
  const [stop, setStop] = useState("");
  const [trailMode, setTrailMode] = useState<TrailMode>("percent");
  const [trail, setTrail] = useState("5");
  const [tif, setTif] = useState<TimeInForce>("day");
  const [exits, setExits] = useState(false);
  const [tp, setTp] = useState("");
  const [sl, setSl] = useState("");
  const [step, setStep] = useState<"edit" | "review">("edit");
  const [result, setResult] = useState<Order | null>(null);
  const [clientOrderId, setClientOrderId] = useState(() => crypto.randomUUID());

  const isOco = side === "sell" && exits;
  const isBracket = side === "buy" && exits;
  const showType = !isOco;
  const needsLimit = !isOco && (type === "limit" || type === "stop_limit");
  const needsStop = !isOco && (type === "stop" || type === "stop_limit");
  const needsTrail = !isOco && type === "trailing_stop";
  const dollarsAllowed = type === "market" && !exits;
  const hasTif = isOco || type !== "market";

  // Brackets only work with market or limit entries.
  useEffect(() => {
    if (isBracket && type !== "market" && type !== "limit") setType("market");
  }, [isBracket, type]);
  useEffect(() => {
    if (!dollarsAllowed && mode === "dollars") setMode("shares");
  }, [dollarsAllowed, mode]);
  // Seed price fields from the current price the first time they're needed.
  useEffect(() => {
    if (!lastPrice) return;
    const at = (f: number) => (lastPrice * f).toFixed(2);
    if (needsLimit && !limit) setLimit(at(1));
    if (needsStop && !stop) setStop(at(side === "sell" ? 0.95 : 1.05));
    if (exits && !tp) setTp(at(1.05));
    if (exits && !sl) setSl(at(0.95));
  }, [lastPrice, needsLimit, needsStop, exits, side, limit, stop, tp, sl]);

  const order: PlaceOrder | null = useMemo(() => {
    if (!isPositiveDecimal(amount)) return null;
    const base = {
      symbol: asset.symbol,
      side,
      ...(mode === "dollars" ? { notional: amount.trim() } : { qty: amount.trim() }),
    };
    if (exits && (!isPositiveDecimal(tp) || !isPositiveDecimal(sl))) return null;
    const exitLegs = exits
      ? { takeProfit: { limitPrice: tp.trim() }, stopLoss: { stopPrice: sl.trim() } }
      : {};
    if (isOco) {
      return { ...base, type: "limit", orderClass: "oco", tif, ...exitLegs };
    }
    if (needsLimit && !isPositiveDecimal(limit)) return null;
    if (needsStop && !isPositiveDecimal(stop)) return null;
    if (needsTrail && !isPositiveDecimal(trail)) return null;
    return {
      ...base,
      type,
      orderClass: isBracket ? "bracket" : "simple",
      tif: type === "market" ? "day" : tif,
      ...(needsLimit ? { limitPrice: limit.trim() } : {}),
      ...(needsStop ? { stopPrice: stop.trim() } : {}),
      ...(needsTrail
        ? trailMode === "percent"
          ? { trailPercent: trail.trim() }
          : { trailPrice: trail.trim() }
        : {}),
      ...exitLegs,
    };
  }, [
    asset.symbol,
    side,
    type,
    mode,
    amount,
    limit,
    stop,
    trail,
    trailMode,
    tif,
    exits,
    tp,
    sl,
    isOco,
    isBracket,
    needsLimit,
    needsStop,
    needsTrail,
  ]);
  const debounced = useDebounced(order, 250);

  const preview = useQuery({
    queryKey: ["order-preview", debounced],
    queryFn: () => sendJson("POST", "/api/me/orders/preview", debounced, orderPreviewSchema),
    enabled: debounced !== null,
    staleTime: 5_000,
    refetchInterval: step === "review" ? 10_000 : false,
  });
  // Buying power and shares held, for before anything is typed.
  const portfolio = usePortfolio();
  const held = portfolio.data?.positions.find((x) => x.symbol === asset.symbol)?.qty ?? "0";

  const invalidate = useInvalidateTrading();
  const submit = useMutation({
    mutationFn: (body: PlaceOrder) => sendJson("POST", "/api/me/orders", body, orderSchema),
    onSuccess: (o) => {
      setResult(o);
      setStep("edit");
      setAmount("");
      setClientOrderId(crypto.randomUUID());
    },
    onSettled: invalidate,
  });

  const p = order && preview.data && debounced === order ? preview.data : null;
  const buyingPower = p?.buyingPower ?? portfolio.data?.buyingPower;
  const sellable = p?.sellableQty ?? held;
  const blockingError = p?.error ?? null;
  const canReview = Boolean(order && p && !blockingError && !preview.isFetching);
  const sideTone = (s: OrderSide) => (s === "buy" ? "text-up" : "text-down");
  const verb = side === "buy" ? "Buy" : "Sell";
  const priceLabel = isOco
    ? "Take-profit"
    : type === "market"
      ? "Est. price"
      : needsLimit
        ? "Limit price"
        : "Est. trigger";

  return (
    <section aria-labelledby="ticket-h" className="rounded-xl border bg-surface p-4">
      <h2 id="ticket-h" className="mb-3 text-sm font-semibold">
        Trade {asset.symbol}
      </h2>

      {step === "edit" ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (canReview) {
              setResult(null);
              submit.reset();
              setStep("review");
            }
          }}
        >
          <Segment
            label="Side"
            value={side}
            onChange={setSide}
            tone={sideTone}
            options={[
              { id: "buy", label: "Buy" },
              { id: "sell", label: "Sell" },
            ]}
          />

          {showType && (
            <div>
              <label htmlFor={ids.type} className="mb-1 block text-xs font-medium text-muted">
                Order type
              </label>
              <select
                id={ids.type}
                value={type}
                onChange={(e) => setType(e.target.value as OrderType)}
                className="h-10 w-full rounded-lg border bg-surface-2 px-3 text-sm"
              >
                {ORDER_TYPES.filter((t) => !isBracket || t === "market" || t === "limit").map(
                  (t) => (
                    <option key={t} value={t}>
                      {ORDER_TYPE_LABEL[t]}
                    </option>
                  ),
                )}
              </select>
              <p className="mt-1 text-xs text-muted">{TYPE_HINT[type]}</p>
            </div>
          )}

          {dollarsAllowed && (
            <Segment
              label="Amount in"
              value={mode}
              onChange={(m) => {
                setMode(m);
                setAmount("");
              }}
              options={[
                { id: "shares", label: "Shares" },
                { id: "dollars", label: "Dollars" },
              ]}
            />
          )}
          <Field
            id={ids.amount}
            label={mode === "dollars" ? "Amount (USD)" : "Shares"}
            prefix={mode === "dollars" ? "$" : undefined}
            placeholder={mode === "dollars" ? "500.00" : asset.fractionable ? "1.5" : "10"}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            hint={
              side === "sell" && sellable != null
                ? `${trimZeros(sellable)} shares available to sell`
                : asset.fractionable
                  ? "Fractional shares allowed"
                  : "Whole shares only"
            }
          />

          {needsStop && (
            <Field
              id={ids.stop}
              label="Stop price"
              prefix="$"
              value={stop}
              onChange={(e) => setStop(e.target.value)}
              hint={
                side === "sell"
                  ? "Triggers if the price falls to this."
                  : "Triggers if the price rises to this."
              }
            />
          )}
          {needsLimit && (
            <Field
              id={ids.limit}
              label="Limit price"
              prefix="$"
              value={limit}
              onChange={(e) => setLimit(e.target.value)}
              hint={
                side === "buy" ? "Fills at this price or lower." : "Fills at this price or higher."
              }
            />
          )}
          {needsTrail && (
            <div className="space-y-2">
              <Segment
                label="Trail by"
                value={trailMode}
                onChange={(m) => {
                  setTrailMode(m);
                  setTrail(m === "percent" ? "5" : lastPrice ? (lastPrice * 0.05).toFixed(2) : "");
                }}
                options={[
                  { id: "percent", label: "Percent" },
                  { id: "dollars", label: "Dollars" },
                ]}
              />
              <Field
                id={ids.trail}
                label={trailMode === "percent" ? "Trail (%)" : "Trail (USD)"}
                prefix={trailMode === "dollars" ? "$" : undefined}
                value={trail}
                onChange={(e) => setTrail(e.target.value)}
                hint={
                  side === "sell"
                    ? "The stop sits this far below the highest price since you placed it."
                    : "The stop sits this far above the lowest price since you placed it."
                }
              />
            </div>
          )}

          <label htmlFor={ids.exits} className="flex cursor-pointer items-start gap-2 text-sm">
            <input
              id={ids.exits}
              type="checkbox"
              checked={exits}
              onChange={(e) => setExits(e.target.checked)}
              className="mt-0.5 size-4 accent-(--accent)"
            />
            <span>
              {side === "buy"
                ? "Add take-profit and stop-loss"
                : "Exit plan: take-profit or stop-loss"}
              <span className="block text-xs text-muted">
                {side === "buy"
                  ? "Bracket order: both exits are placed once the buy fills."
                  : "One-cancels-other: whichever fills first cancels the other."}
              </span>
            </span>
          </label>
          {exits && (
            <div className="grid grid-cols-2 gap-2">
              <Field
                id={ids.tp}
                label="Take-profit"
                prefix="$"
                value={tp}
                onChange={(e) => setTp(e.target.value)}
              />
              <Field
                id={ids.sl}
                label="Stop-loss"
                prefix="$"
                value={sl}
                onChange={(e) => setSl(e.target.value)}
              />
            </div>
          )}

          {hasTif && (
            <div>
              <label htmlFor={ids.tif} className="mb-1 block text-xs font-medium text-muted">
                Good for
              </label>
              <select
                id={ids.tif}
                value={tif}
                onChange={(e) => setTif(e.target.value as TimeInForce)}
                className="h-10 w-full rounded-lg border bg-surface-2 px-3 text-sm"
              >
                <option value="day">Today (expires at 4pm ET)</option>
                <option value="gtc">Until cancelled</option>
              </select>
              {isBracket && <p className="mt-1 text-xs text-muted">Exits stay until cancelled.</p>}
            </div>
          )}

          <dl className="space-y-1 rounded-lg bg-surface-2/60 p-3 text-sm">
            <div className="flex justify-between">
              <dt className="text-muted">{priceLabel}</dt>
              <dd className="num">{p ? `$${formatPrice(Number(p.estPrice))}` : "—"}</dd>
            </div>
            {mode === "dollars" && (
              <div className="flex justify-between">
                <dt className="text-muted">Est. shares</dt>
                <dd className="num">{p ? trimZeros(p.qty) : "—"}</dd>
              </div>
            )}
            <div className="flex justify-between font-medium">
              <dt>{side === "buy" ? "Est. cost" : "Est. proceeds"}</dt>
              <dd className="num">{p ? formatUsd(p.estAmount) : "—"}</dd>
            </div>
            <div className="flex justify-between text-xs text-muted">
              <dt>Buying power</dt>
              <dd className="num">{buyingPower ? formatUsd(buyingPower) : "—"}</dd>
            </div>
          </dl>

          {blockingError && (
            <p role="alert" className="flex gap-2 text-sm text-down">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
              {blockingError}
            </p>
          )}
          {p?.warnings.map((w) => (
            <p key={w} className="flex gap-2 text-xs text-muted">
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              {w}
            </p>
          ))}

          <button
            type="submit"
            disabled={!canReview}
            className={cn(
              "flex h-10 w-full items-center justify-center gap-2 rounded-lg text-sm font-semibold text-white disabled:opacity-50",
              side === "buy" ? "bg-up" : "bg-down",
            )}
          >
            {preview.isFetching && order && <Loader2 className="size-4 animate-spin" aria-hidden />}
            Review {verb.toLowerCase()} order
          </button>
        </form>
      ) : (
        <div className="space-y-3">
          <p className="text-sm">{order ? describe(order, asset.symbol) : ""}</p>
          <dl className="space-y-1 rounded-lg bg-surface-2/60 p-3 text-sm">
            <div className="flex justify-between font-medium">
              <dt>{side === "buy" ? "Est. cost" : "Est. proceeds"}</dt>
              <dd className="num">{p ? formatUsd(p.estAmount) : "—"}</dd>
            </div>
          </dl>
          {p?.warnings.map((w) => (
            <p key={w} className="flex gap-2 text-xs text-muted">
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              {w}
            </p>
          ))}
          {submit.error && (
            <p role="alert" className="flex gap-2 text-sm text-down">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
              {submit.error.message}
            </p>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setStep("edit")}
              className="h-10 flex-1 rounded-lg border text-sm font-medium hover:bg-surface-2"
            >
              Edit
            </button>
            <button
              type="button"
              disabled={submit.isPending || !order}
              onClick={() => order && submit.mutate({ ...order, clientOrderId })}
              className={cn(
                "flex h-10 flex-[2] items-center justify-center gap-2 rounded-lg text-sm font-semibold text-white disabled:opacity-60",
                side === "buy" ? "bg-up" : "bg-down",
              )}
            >
              {submit.isPending && <Loader2 className="size-4 animate-spin" aria-hidden />}
              Place {verb.toLowerCase()} order
            </button>
          </div>
        </div>
      )}

      {result && step === "edit" && (
        <p
          role="status"
          className={cn(
            "mt-3 flex gap-2 rounded-lg p-3 text-sm",
            result.status === "filled"
              ? "bg-up/10"
              : result.status === "open"
                ? "bg-accent/10"
                : "bg-down/10",
          )}
        >
          {result.status === "rejected" ? (
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-down" aria-hidden />
          ) : (
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-up" aria-hidden />
          )}
          <span>
            {result.status === "filled"
              ? `${result.side === "buy" ? "Bought" : "Sold"} ${trimZeros(result.filledQty)} ${result.symbol} at $${formatPrice(Number(result.avgFillPrice))}.${result.legs?.some((l) => l.status === "open") ? " Your exits are now working." : ""}`
              : result.status === "open"
                ? result.type === "market"
                  ? "Order queued. It will fill when the market opens."
                  : result.orderClass === "oco"
                    ? "Exit plan placed. Whichever side fills first cancels the other."
                    : "Order placed. It will fill when its price is reached."
                : `Order ${result.status}${result.rejectReason ? `: ${result.rejectReason}` : "."}`}
          </span>
        </p>
      )}
      <p className="mt-3 text-[0.7rem] leading-snug text-muted">
        Simulated order with paper money. Fills are approximations of real market prices.
      </p>
    </section>
  );
}
