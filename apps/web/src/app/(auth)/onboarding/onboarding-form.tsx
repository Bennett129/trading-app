"use client";

import { formatUsd } from "@trading/shared";
import { Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { type BalanceChoice, BalancePicker } from "@/components/balance-picker";

export function OnboardingForm({ email }: { email: string }) {
  const router = useRouter();
  const [choice, setChoice] = useState<BalanceChoice>({ value: 10_000, error: null });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (choice.value == null) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/me/onboarding", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ startingBalance: choice.value }),
      });
      // 409 means this account was already set up (e.g. in another tab): carry on.
      if (!res.ok && res.status !== 409) throw new Error(String(res.status));
      router.replace("/");
      router.refresh();
    } catch {
      setError("Could not create your account. Try again.");
      setSubmitting(false);
    }
  };

  return (
    <section className="rounded-xl border bg-surface p-6 shadow-sm">
      <p className="text-xs text-muted">Signed in as {email}</p>
      <h1 className="mt-1 text-xl font-semibold">Choose your starting balance</h1>
      <p className="mt-1 mb-6 text-sm text-muted">
        This is the paper money you'll trade with. You can reset it any time in Settings, and your
        history is kept.
      </p>

      <BalancePicker onChange={setChoice} />

      {error && (
        <p role="alert" className="mt-4 text-sm text-down">
          {error}
        </p>
      )}

      <button
        type="button"
        onClick={submit}
        disabled={submitting || choice.value == null}
        className="mt-6 flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-accent text-sm font-semibold text-accent-fg hover:opacity-90 disabled:opacity-60"
      >
        {submitting && <Loader2 className="size-4 animate-spin" aria-hidden />}
        {choice.value == null
          ? "Enter a valid amount"
          : `Start with ${formatUsd(choice.value, { maximumFractionDigits: 2 })}`}
      </button>
    </section>
  );
}
