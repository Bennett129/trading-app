"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import {
  type Asset,
  formatUsd,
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

export function OrderTicket({ asset, lastPrice }: { asset: Asset; lastPrice: number | null }) {
  const ids = { amount: useId(), limit: useId(), tif: useId() };
  const [side, setSide] = useState<OrderSide>("buy");
  const [type, setType] = useState<OrderType>("market");
  const [mode, setMode] = useState<AmountMode>("shares");
  const [amount, setAmount] = useState("");
  const [limit, setLimit] = useState("");
  const [tif, setTif] = useState<TimeInForce>("day");
  const [step, setStep] = useState<"edit" | "review">("edit");
  const [result, setResult] = useState<Order | null>(null);
  const [clientOrderId, setClientOrderId] = useState(() => crypto.randomUUID());

  // Seed the limit with the current price the first time it's needed.
  useEffect(() => {
    if (type === "limit" && !limit && lastPrice) setLimit(lastPrice.toFixed(2));
  }, [type, limit, lastPrice]);
  // Dollar amounts only apply to market orders.
  useEffect(() => {
    if (type === "limit" && mode === "dollars") setMode("shares");
  }, [type, mode]);

  const order: PlaceOrder | null = useMemo(() => {
    if (!isPositiveDecimal(amount)) return null;
    if (type === "limit" && !isPositiveDecimal(limit)) return null;
    return {
      symbol: asset.symbol,
      side,
      type,
      tif: type === "limit" ? tif : "day",
      ...(mode === "dollars" ? { notional: amount.trim() } : { qty: amount.trim() }),
      ...(type === "limit" ? { limitPrice: limit.trim() } : {}),
    };
  }, [asset.symbol, side, type, mode, amount, limit, tif]);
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
          <Segment
            label="Order type"
            value={type}
            onChange={setType}
            options={[
              { id: "market", label: "Market" },
              { id: "limit", label: "Limit" },
            ]}
          />
          {type === "market" && (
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
          {type === "limit" && (
            <>
              <Field
                id={ids.limit}
                label="Limit price"
                prefix="$"
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
                hint={
                  side === "buy"
                    ? "Fills at this price or lower."
                    : "Fills at this price or higher."
                }
              />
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
              </div>
            </>
          )}

          <dl className="space-y-1 rounded-lg bg-surface-2/60 p-3 text-sm">
            <div className="flex justify-between">
              <dt className="text-muted">{type === "limit" ? "Limit price" : "Est. price"}</dt>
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
          <p className="text-sm">
            <span className={cn("font-semibold", sideTone(side))}>{verb}</span>{" "}
            {mode === "dollars" ? (
              <>
                <span className="num font-semibold">{formatUsd(amount)}</span> of
              </>
            ) : (
              <>
                <span className="num font-semibold">{trimZeros(amount)}</span>{" "}
                {Number(amount) === 1 ? "share" : "shares"} of
              </>
            )}{" "}
            <span className="font-mono font-semibold">{asset.symbol}</span>{" "}
            {type === "market" ? "at market" : `with a limit of $${limit}`}
            {type === "limit" && (tif === "gtc" ? ", until cancelled" : ", today only")}.
          </p>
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
              ? `${result.side === "buy" ? "Bought" : "Sold"} ${trimZeros(result.filledQty)} ${result.symbol} at $${formatPrice(Number(result.avgFillPrice))}.`
              : result.status === "open"
                ? result.type === "market"
                  ? "Order queued. It will fill when the market opens."
                  : "Order placed. It will fill if the price reaches your limit."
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
