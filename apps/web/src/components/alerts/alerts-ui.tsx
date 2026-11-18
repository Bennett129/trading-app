"use client";

import type { Alert, AlertTrigger } from "@trading/shared";
import { BellRing, Loader2, Mail, Pause, Play, Trash2 } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";
import { useCreateAlert, useDeleteAlert, useUpdateAlert } from "@/lib/alerts";
import { cn } from "@/lib/cn";
import { formatPrice } from "@/lib/format";

const when = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

const STATUS_STYLE: Record<Alert["status"], string> = {
  active: "bg-accent/10 text-accent",
  triggered: "bg-up/10 text-up",
  disabled: "bg-surface-2 text-muted",
  expired: "bg-surface-2 text-muted",
};

function describe(a: Alert) {
  const where =
    a.kind === "price"
      ? `$${formatPrice(Number(a.price))}`
      : `trendline from $${formatPrice(Number(a.anchors?.[0]?.price))} to $${formatPrice(Number(a.anchors?.[1]?.price))}`;
  return `${a.direction === "above" ? "Rises above" : "Falls below"} ${where}${a.trigger === "close" ? " (on a 1-min close)" : ""}`;
}

export function AlertsList({
  alerts,
  showSymbol = true,
}: {
  alerts: Alert[];
  showSymbol?: boolean;
}) {
  const update = useUpdateAlert();
  const remove = useDeleteAlert();
  const [error, setError] = useState<string | null>(null);
  const run = (p: Promise<unknown>) =>
    p.then(() => setError(null)).catch((e: Error) => setError(e.message));

  if (alerts.length === 0) {
    return <p className="px-4 py-6 text-center text-sm text-muted">No alerts yet.</p>;
  }
  return (
    <div>
      <ul className="divide-y">
        {alerts.map((a) => (
          <li
            key={a.id}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-(--pad) text-sm"
          >
            {showSymbol && (
              <Link
                href={`/stocks/${encodeURIComponent(a.symbol)}`}
                className="w-16 font-mono font-semibold hover:text-accent"
              >
                {a.symbol}
              </Link>
            )}
            <span className="min-w-0 flex-1">
              {describe(a)}
              {a.note && <span className="block text-xs text-muted">{a.note}</span>}
              {a.triggeredAt && (
                <span className="block text-xs text-muted">
                  Fired {when.format(new Date(a.triggeredAt))} ET at $
                  {formatPrice(Number(a.triggeredPrice))}
                </span>
              )}
            </span>
            {a.email && <Mail className="size-4 text-muted" aria-label="Emails you" />}
            <span
              className={cn("rounded px-1.5 py-0.5 text-xs capitalize", STATUS_STYLE[a.status])}
            >
              {a.status}
            </span>
            <span className="flex gap-1">
              {a.status === "active" ? (
                <button
                  type="button"
                  onClick={() => run(update.mutateAsync({ id: a.id, status: "disabled" }))}
                  className="grid size-8 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-text"
                  aria-label={`Pause alert: ${describe(a)}`}
                >
                  <Pause className="size-4" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => run(update.mutateAsync({ id: a.id, status: "active" }))}
                  className="grid size-8 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-text"
                  aria-label={`Re-arm alert: ${describe(a)}`}
                >
                  <Play className="size-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => run(update.mutateAsync({ id: a.id, email: !a.email }))}
                className={cn(
                  "grid size-8 place-items-center rounded-md hover:bg-surface-2",
                  a.email ? "text-accent" : "text-muted hover:text-text",
                )}
                aria-label={
                  a.email ? "Stop emailing for this alert" : "Also email me for this alert"
                }
                aria-pressed={a.email}
              >
                <Mail className="size-4" />
              </button>
              <button
                type="button"
                onClick={() => run(remove.mutateAsync(a.id))}
                className="grid size-8 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-down"
                aria-label={`Delete alert: ${describe(a)}`}
              >
                <Trash2 className="size-4" />
              </button>
            </span>
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="px-4 pb-3 text-xs text-down">
          {error}
        </p>
      )}
    </div>
  );
}

/** Keyboard-friendly way to add an alert (the chart tools do the same with the mouse). */
export function NewAlertForm({
  symbol,
  lastPrice,
}: {
  symbol?: string;
  lastPrice?: number | null;
}) {
  const ids = { symbol: useId(), price: useId(), trigger: useId(), email: useId(), note: useId() };
  const create = useCreateAlert();
  const [sym, setSym] = useState(symbol ?? "");
  const [price, setPrice] = useState("");
  const [trigger, setTrigger] = useState<AlertTrigger>("touch");
  const [email, setEmail] = useState(false);
  const [note, setNote] = useState("");
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const input =
    "h-9 w-full rounded-lg border bg-surface-2 px-3 text-sm focus:bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-ring";

  return (
    <form
      className="grid gap-2 border-b px-4 py-3 sm:grid-cols-[repeat(auto-fit,minmax(8rem,1fr))] sm:items-end"
      onSubmit={(e) => {
        e.preventDefault();
        create
          .mutateAsync({
            symbol: (symbol ?? sym).trim(),
            kind: "price",
            price: price.trim(),
            trigger,
            email,
            ...(note.trim() ? { note: note.trim() } : {}),
          })
          .then((a) => {
            setMessage({
              ok: true,
              text: `Alert set: ${a.symbol} ${a.direction} $${formatPrice(Number(a.price))}.`,
            });
            setPrice("");
            setNote("");
          })
          .catch((err: Error) => setMessage({ ok: false, text: err.message }));
      }}
    >
      {!symbol && (
        <div>
          <label htmlFor={ids.symbol} className="mb-1 block text-xs font-medium text-muted">
            Symbol
          </label>
          <input
            id={ids.symbol}
            required
            value={sym}
            onChange={(e) => setSym(e.target.value.toUpperCase())}
            placeholder="AAPL"
            className={cn(input, "font-mono uppercase")}
          />
        </div>
      )}
      <div>
        <label htmlFor={ids.price} className="mb-1 block text-xs font-medium text-muted">
          Alert at price
        </label>
        <input
          id={ids.price}
          required
          inputMode="decimal"
          value={price}
          onChange={(e) => setPrice(e.target.value)}
          placeholder={lastPrice ? lastPrice.toFixed(2) : "150.00"}
          className={cn(input, "num")}
        />
      </div>
      <div>
        <label htmlFor={ids.trigger} className="mb-1 block text-xs font-medium text-muted">
          Fires on
        </label>
        <select
          id={ids.trigger}
          value={trigger}
          onChange={(e) => setTrigger(e.target.value as AlertTrigger)}
          className={input}
        >
          <option value="touch">Any touch</option>
          <option value="close">1-min close beyond</option>
        </select>
      </div>
      <div>
        <label htmlFor={ids.note} className="mb-1 block text-xs font-medium text-muted">
          Note (optional)
        </label>
        <input
          id={ids.note}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={200}
          className={input}
        />
      </div>
      <label htmlFor={ids.email} className="flex h-9 cursor-pointer items-center gap-2 text-sm">
        <input
          id={ids.email}
          type="checkbox"
          checked={email}
          onChange={(e) => setEmail(e.target.checked)}
          className="size-4 accent-(--accent)"
        />
        Email me too
      </label>
      <button
        type="submit"
        disabled={create.isPending}
        className="flex h-9 items-center justify-center gap-2 rounded-lg bg-accent px-3 text-sm font-semibold text-accent-fg disabled:opacity-60"
      >
        {create.isPending ? (
          <Loader2 className="size-4 animate-spin" aria-hidden />
        ) : (
          <BellRing className="size-4" aria-hidden />
        )}
        Add alert
      </button>
      {message && (
        <p
          role="status"
          className={cn("text-xs sm:col-span-full", message.ok ? "text-up" : "text-down")}
        >
          {message.text}
        </p>
      )}
      <p className="text-xs text-muted sm:col-span-full">
        The direction is set from the current price: a level above it alerts when the price rises to
        it.
      </p>
    </form>
  );
}
