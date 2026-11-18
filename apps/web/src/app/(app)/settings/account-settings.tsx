"use client";

import { formatUsd, type PaperAccount } from "@trading/shared";
import { Loader2, RotateCcw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { type BalanceChoice, BalancePicker } from "@/components/balance-picker";

const dateFmt = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });

export function AccountSettings({ email, account }: { email: string; account: PaperAccount }) {
  const router = useRouter();
  const [resetting, setResetting] = useState(false);
  const [choice, setChoice] = useState<BalanceChoice>({
    value: Number(account.startingBalance),
    error: null,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = async () => {
    if (choice.value == null) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/me/account/reset", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ startingBalance: choice.value }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setResetting(false);
      router.refresh();
    } catch {
      setError("Could not reset the account. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mb-6 rounded-xl border bg-surface p-(--pad)" aria-labelledby="account-h">
      <h2 id="account-h" className="text-base font-semibold">
        Account
      </h2>
      <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-xs text-muted">Email</dt>
          <dd className="truncate font-medium">{email}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Starting balance</dt>
          <dd className="num font-medium">{formatUsd(account.startingBalance)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Cash</dt>
          <dd className="num font-medium">{formatUsd(account.cash)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Opened</dt>
          <dd className="font-medium">{dateFmt.format(new Date(account.createdAt))}</dd>
        </div>
      </dl>

      {!resetting ? (
        <button
          type="button"
          onClick={() => setResetting(true)}
          className="mt-5 inline-flex h-9 items-center gap-2 rounded-lg border px-3 text-sm font-medium hover:bg-surface-2"
        >
          <RotateCcw className="size-4" aria-hidden /> Reset paper account…
        </button>
      ) : (
        <div className="mt-5 rounded-lg border bg-surface-2/50 p-4">
          <p className="text-sm font-medium">Start over with a new balance</p>
          <p className="mt-1 mb-4 text-xs text-muted">
            Your current account is archived, not deleted: past trades and performance stay visible
            in the calendar. Open orders will be cancelled.
          </p>
          <BalancePicker initial={Number(account.startingBalance)} onChange={setChoice} />
          {error && (
            <p role="alert" className="mt-3 text-sm text-down">
              {error}
            </p>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={reset}
              disabled={busy || choice.value == null}
              className="inline-flex h-9 items-center gap-2 rounded-lg bg-down px-3 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
            >
              {busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
              {choice.value == null
                ? "Enter a valid amount"
                : `Reset to ${formatUsd(choice.value, { maximumFractionDigits: 2 })}`}
            </button>
            <button
              type="button"
              onClick={() => setResetting(false)}
              className="h-9 rounded-lg px-3 text-sm text-muted hover:bg-surface-2 hover:text-text"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
