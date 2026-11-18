"use client";

import { AlertsList, NewAlertForm } from "@/components/alerts/alerts-ui";
import { OpenOrdersTable } from "@/components/trading/tables";
import { useAlerts } from "@/lib/alerts";
import { useOrders } from "@/lib/trading";

export function AlertsView() {
  const alerts = useAlerts();
  const orders = useOrders("open");
  const list = alerts.data ?? [];
  const active = list.filter((a) => a.status === "active");
  const past = list.filter((a) => a.status !== "active");
  // Price-triggered orders act like alerts that also trade.
  const triggered = (orders.data ?? []).filter((o) => o.type !== "market");

  return (
    <div className="space-y-4">
      <section aria-labelledby="new-alert-h" className="rounded-xl border bg-surface">
        <h2 id="new-alert-h" className="border-b px-4 py-3 text-sm font-semibold">
          New alert
        </h2>
        <NewAlertForm />
        <p className="px-4 py-2 text-xs text-muted">
          On a stock's chart you can also click the bell or trendline tool and draw alerts directly,
          then drag them to adjust.
        </p>
      </section>

      <section aria-labelledby="active-h" className="rounded-xl border bg-surface">
        <h2 id="active-h" className="border-b px-4 py-3 text-sm font-semibold">
          Active alerts {active.length > 0 && <span className="text-muted">({active.length})</span>}
        </h2>
        {alerts.isLoading ? (
          <p className="p-4 text-sm text-muted">Loading…</p>
        ) : (
          <AlertsList alerts={active} />
        )}
      </section>

      <section aria-labelledby="orders-h" className="rounded-xl border bg-surface">
        <h2 id="orders-h" className="border-b px-4 py-3 text-sm font-semibold">
          Working stops and limits
        </h2>
        <OpenOrdersTable orders={triggered} />
      </section>

      {past.length > 0 && (
        <section aria-labelledby="past-h" className="rounded-xl border bg-surface">
          <h2 id="past-h" className="border-b px-4 py-3 text-sm font-semibold">
            Fired, paused and expired
          </h2>
          <AlertsList alerts={past} />
        </section>
      )}
      <p className="text-xs text-muted">
        Alerts are checked every 10 seconds and against 1-minute bars, from pre-market to after
        hours. Email alerts go to your sign-in address.
      </p>
    </div>
  );
}
